import {gpuView,sampledView} from './metal-view.mjs';
import {check} from './metal-wire.mjs';

// Each entry selects the ABI validated in metal-bridge/src/siri.rs. The
// guest provides the actual program, its constants and every draw input.
const pairs=[
  ['quadGen','blitNearest',['vec2f']],
  ['shadowGenVert','shadowFrag',['vec2f','vec2f']],
  ['sphereVert','sphereFrag',[]],
  ['compSphereVert','compositeSphere',['vec2f','vec3f','f32','f32','f32','f32']],
  ['siriChipVert','siriChipFrag',['f32','f32','f32','f32','u32']]
];
export function siriProfile(vs,fs){
  const i=pairs.findIndex(([a,b])=>a===vs&&b===fs);
  return i<0?0:64+i*2;
}

export function siriPrelude(profile){
  const types=pairs[(profile-64)/2][2];
  const fields=types.map((t,i)=>'@location('+i+') '+(t==='u32'?'@interpolate(flat) ':'')+'f'+(i+1)+':'+t);
  const vars=types.map((_,i)=>'input.f'+(i+1));
  if(profile===70)vars.push('quantizeToF16(textureLoad(previous,vec2i(input.f0.xy),i32(sample)))');
  return `
struct AirVertex {
  @builtin(position) f0:vec4f,
  ${fields.join(',\n  ')}
}
@group(0) @binding(0) var<uniform> metalData:array<vec4u,32>;
@group(0) @binding(1) var<storage,read> geometry:array<u32>;
@group(0) @binding(2) var noise:texture_3d<f32>;
@group(0) @binding(3) var noiseFilter:sampler;
@group(0) @binding(4) var image0:texture_2d<f32>;
@group(0) @binding(5) var image1:texture_2d<f32>;
@group(0) @binding(6) var nearest:sampler;
@group(0) @binding(7) var linearFilter:sampler;
@group(0) @binding(8) var previous:texture_multisampled_2d<f32>;
@vertex fn vs(@builtin(vertex_index) v:u32,@builtin(instance_index) i:u32)->AirVertex {
  return airVertex(v & 65535u${profile===72?',i & 65535u':''});
}
@fragment fn fs(input:AirVertex${profile===70?',@builtin(sample_index) sample:u32':''})->@location(0) ${profile===68?'f32':'vec4f'} {
  return airFragment(${['input.f0',...vars].join(',')});
}
`;
}

export function siriBindings(render,profile,entries,copy){
  const {cmd,encoder,vertex,fragment,target,scratch}=render;
  const {gpu}=cmd;
  const bind=(binding,resource)=>entries.push({binding,resource});
  const texture=(binding,slot,volume=false)=>{
    const t=(volume?render.vertexTextures:render.textures).get(slot);
    check(t?.kind==='texture'&&(t.slices??1)===1&&t.samples===1&&t.volume===volume&&t.mips===1&&t!==target&&
      (t.glass||t.format==='r8unorm'||t.format==='r16float'||t.format==='rgba8unorm'),'Siri texture '+slot);
    if(!render.inputs.has(t))render.sync(t,false);
    render.inputs.add(t);
    bind(binding,sampledView(render,t));
  };
  if(profile>=68){
    const stream=vertex.get(0);
    check(stream,'missing vertex geometry');
    const [id,at]=stream,resource=cmd.objects.get(id);
    const length=Math.min(resource?.size-at,(profile===72?48:16)*65536);
    check(length>=16&&length%4===0,'geometry length');
    // Storage-buffer offsets have stronger alignment requirements than
    // Metal offsets. Snapshot the bound range at this point in GPU order.
    render.reserve(length);
    const buffer=gpu.createBuffer({size:length,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.STORAGE});
    scratch.push(buffer);
    encoder.copyBufferToBuffer(render.get(id,at,length),at,buffer,0,length);
    bind(1,{buffer});
    texture(2,0,true);
    cmd.noiseSampler??=gpu.createSampler({minFilter:'linear',magFilter:'linear',
      addressModeU:'repeat',addressModeV:'repeat',addressModeW:'repeat'});
    bind(3,cmd.noiseSampler);
    if(profile===72)copy(vertex,1,0,480);
    else copy(vertex,2,16,96);
  }
  if(profile!==68){
    texture(4,0);
    if(profile===64){
      cmd.nearest??=gpu.createSampler();
      bind(6,cmd.nearest);
    }else{
      cmd.sampler??=gpu.createSampler({minFilter:'linear',magFilter:'linear'});
      bind(7,cmd.sampler);
    }
  }
  switch(profile){
    case 64:copy(fragment,3,480,4);break;
    case 66:
      copy(vertex,0,0,4);copy(vertex,1,4,4);
      copy(fragment,0,480,4);
      texture(5,1);break;
    case 70:
      copy(vertex,1,4,4);
      for(let i=0;i<4;i++)copy(fragment,i,480+i*4,4);
      bind(8,priorSamples(render));
      break;
    case 72:copy(fragment,0,480,24);copy(fragment,1,504,4);break;
  }
}

export function priorSamples(render){
  const {target,cmd,scratch}=render;
  check(target.samples===4,'multisample color input');
  if(!render.prior){
    render.reserve(target.width*target.height*target.bpp*4);
    render.prior=cmd.gpu.createTexture({size:[target.width,target.height],format:target.format,
      sampleCount:4,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
    scratch.push(render.prior);
  }
  return render.prior.createView();
}

// Multisampled textures cannot use copyTextureToTexture. Keep one value
// per sample when reading the previous color attachment for a later draw.
export function snapshotSamples(render,scissor){
  const {cmd,encoder,target,prior}=render,{gpu}=cmd;
  const pipelines=cmd.sampleCopies??=new Map();
  if(!pipelines.has(target.format)){
    const module=gpu.createShaderModule({code:`
@group(0) @binding(0) var source:texture_multisampled_2d<f32>;
@vertex fn vs(@builtin(vertex_index) n:u32)->@builtin(position) vec4f {
  let p=array<vec2f,3>(vec2f(-1,-1),vec2f(-1,3),vec2f(3,-1));
  return vec4f(p[n],0,1);
}
@fragment fn fs(@builtin(position) p:vec4f,@builtin(sample_index) i:u32)->@location(0) vec4f {
  return textureLoad(source,vec2i(p.xy),i32(i));
}`});
    pipelines.set(target.format,gpu.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},
      multisample:{count:4},fragment:{module,entryPoint:'fs',targets:[{format:target.format}]}}));
  }
  const pipe=pipelines.get(target.format);
  const group=gpu.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[{binding:0,resource:gpuView(target)}]});
  const pass=encoder.beginRenderPass({colorAttachments:[{view:prior.createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});
  // The fragment reads exactly its own pixel. Tile draws can only
  // observe the samples in their scissor rectangle.
  if(scissor)pass.setScissorRect(...scissor);
  pass.setPipeline(pipe);pass.setBindGroup(0,group);pass.draw(3);pass.end();
}
