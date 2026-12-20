import {check,view} from './metal-wire.mjs';
import {gpuView,filteredMip} from './metal-view.mjs';

export const tileKernels=['variable_blur_copy_base_mip_compute','variable_blur_downsample_compute',
  'variable_blur_downsample_compute_agx2'];

// Lower a Metal imageblock write to one WebGPU attachment per mip. The
// reduction taps read the original input, so no tile-local storage escapes
// the dispatch, and both BGRA and float IOSurface formats are supported.
const common=`
@group(0) @binding(0) var<uniform> data:array<vec4u,2>;
@group(0) @binding(1) var src:texture_2d<f32>;
@group(0) @binding(2) var linearSampler:sampler;
@vertex fn vs(@builtin(vertex_index) n:u32)->@builtin(position) vec4f {
  let p=array<vec2f,3>(vec2f(-1,-1),vec2f(-1,3),vec2f(3,-1));
  return vec4f(p[n],0,1);
}
fn add4(a:vec4f,b:vec4f,c:vec4f,d:vec4f)->vec4f {
  return quantizeToF16(quantizeToF16(quantizeToF16(a+b)+c)+d);
}
`;
const base=`
fn pair(w:u32)->vec2i {return bitcast<vec2i>(vec2u(w<<16u,w))>>vec2u(16u);}
fn readBase(p:vec2i)->vec4f {
  let xy=p+pair(data[0].x);
  let lo=pair(data[0].z); let hi=pair(data[0].w);
  let mode=(data[1].z>>24u)&255u;
  if(mode==0u&&(any(xy<lo)||any(xy>hi))){return vec4f(0);}
  var q=xy;
  if(mode==2u){
    q=select(q,2*lo-q,q<lo);
    q=select(q,2*hi-q,q>hi);
  }
  q=clamp(q,lo,hi);
  if(any(vec2u(q)>=textureDimensions(src))){return vec4f(0);}
  return quantizeToF16(textureLoad(src,q,0));
}
fn tap(p:vec2i)->vec4f {
  let q=2*p;
  return quantizeToF16(add4(readBase(q+vec2i(0,1)),readBase(q+vec2i(1)),
    readBase(q+vec2i(1,0)),readBase(q))*0.25);
}
`;
const down=`
fn tap(p:vec2i)->vec4f {
  let uv=(vec2f(p)+0.5)*bitcast<vec2f>(data[0].zw);
  return quantizeToF16(textureSampleLevel(src,linearSampler,uv,0.0));
}
`;
function pipeline(gpu,kernel,format,copy){
  const f16=!!gpu.features?.has('shader-f16');
  const key=format+':'+copy+':'+Number(f16);
  if(!kernel.formats.has(key)){
    const hdr=f16?`enable f16;\n${common.replace('return quantizeToF16(quantizeToF16(quantizeToF16(a+b)+c)+d);','return vec4f(((vec4h(a)+vec4h(b))+vec4h(c))+vec4h(d));')}`:common;
    const code=hdr+(kernel.tile===138?base:down)+(copy?'':kernel.code)+`
@fragment fn fs(@builtin(position) xy:vec4f)->@location(0) vec4f {
  return ${copy?'readBase':'reduceTile'}(vec2i(xy.xy));
}`;
    const module=gpu.createShaderModule({label:'QuartzCore imageblock',code});
    const p=gpu.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},
      fragment:{module,entryPoint:'fs',targets:[{format}]}});
    kernel.formats.set(key,p);
  }
  return kernel.formats.get(key);
}

export async function dispatchTile(c,groups,dirty){
  const {cmd,kernel,encoder}=c,{gpu}=cmd;
  const [src,dst]=c.textures;
  const copy=kernel.tile===138;
  for(const t of [src,dst])check(t?.kind==='texture'&&t.glass&&t.samples===1&&t.slices===1,'imageblock texture '+t?.format);
  const [id,at]=c.buffers[0]||[],b=cmd.objects.get(id);
  const size=copy?32:16;
  check(b?.kind==='buffer'&&b.at&&at+size<=b.size&&!dirty?.get(b)?.some(([lo,hi])=>lo<at+size&&hi>at),'imageblock constants');
  // The target mip is part of the shared parameter buffer. Read this
  // small immutable range once and use the same snapshot in the shader.
  const bytes=await cmd.memory.read(b.at+at,size),u=view(bytes);
  const word=p=>u.getUint16(p,true);
  const level=copy?0:word(0),to=copy?word(24):word(2);
  check(level<src.mips&&to<dst.mips,'imageblock mip '+[level,src.mips,to,dst.mips]);
  const outputs=[];
  if(copy&&!u.getUint8(26))outputs.push([to-1,word(16),word(18),true]);
  outputs.push([to,word(copy?20:4),word(copy?22:6),false]);
  const [nx,ny]=groups;
  const [tw,th]=copy?[32,32]:kernel.tile===140?[16,32]:groups.slice(2);
  c.reserve(32);
  const uniform=gpu.createBuffer({size:32,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  c.scratch.push(uniform);gpu.queue.writeBuffer(uniform,0,bytes);
  c.sync(src,false);c.sync(dst,false);
  for(const [mip,w,h,writeBase] of outputs){
    check(mip>=0&&mip<dst.mips&&(src.handle!==dst.handle||level+src.baseMip!==mip+dst.baseMip),'imageblock alias');
    const div=copy&&!writeBase?2:1;
    const width=Math.min(w,nx*tw/div,Math.max(1,dst.width>>mip));
    const height=Math.min(h,ny*th/div,Math.max(1,dst.height>>mip));
    if(!width||!height)continue;
    const pipe=pipeline(gpu,kernel,dst.format,writeBase);
    const entries=[{binding:0,resource:{buffer:uniform}},{binding:1,resource:filteredMip(c,src,level)}];
    if(!copy)entries.push({binding:2,resource:cmd.edgeSampler??=gpu.createSampler({minFilter:'linear',magFilter:'linear'})});
    const bind=gpu.createBindGroup({layout:pipe.getBindGroupLayout(0),entries});
    const pass=encoder.beginRenderPass({colorAttachments:[{view:gpuView(dst,mip,1),loadOp:'load',storeOp:'store'}]});
    pass.setPipeline(pipe);pass.setBindGroup(0,bind);pass.setScissorRect(0,0,width,height);pass.draw(3);pass.end();
  }
  c.sync(dst,true);
}
