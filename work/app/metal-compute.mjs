import {dispatchLuma} from './metal-luma.mjs';
import {addressWGSL,samplingMode} from './metal-sampling.mjs';
import {tileKernels,dispatchTile} from './metal-tile.mjs';
import {bindSamplers} from './metal-state.mjs';
import {gpuView,filteredMip} from './metal-view.mjs';
import {check,residency,view,u32,u64} from './metal-wire.mjs';
import {compile,storageFormats} from './metal-pipeline.mjs';

// RGFX compute pipeline reflection. The storage format is a property of the
// bound texture in Metal, but part of the shader interface in WebGPU.
export function computePipeline(cmd,id,bytes,seq){
  const v=view(bytes),reply=new Uint8Array(80),out=view(reply);
  out.setUint32(0,1026,true);out.setUint32(4,80,true);
  out.setBigUint64(8,BigInt(seq),true);out.setBigUint64(16,BigInt(id),true);
  out.setUint32(72,1,true);
  let name='descriptor';
  try{
    const p=u32(v,32),n=u32(v,36);
    check(p>=96&&n>0&&n<=256&&p+n<=bytes.length,'entry range');
    name=new TextDecoder().decode(bytes.subarray(p,p+n)).replace(/\0$/,'');
    check([64,72,88,92].every(i=>!u32(v,i))&&!(u32(v,48)&~1),'compute state '+[44,48,64,72,88,92].map(p=>u32(v,p)).join('/'));
    const at=u32(v,40),count=u32(v,44);
    check(!count||(count<=128&&at>=96&&at+count*40<=bytes.length),'compute constants');
    const api=cmd.compiler;
    const tile=tileKernels.indexOf(name);
    let profile;
    const luma=name==='compute_average_luma'?143:name==='compute_sum_luma'?144:0;
    if(name==='ci_clampRect_premul_srgb_to_linear_unpremul_swizzle_argb')profile=145;
    else if(name==='ci_asgDownH_affine_nearest')profile=146;
    else if(name==='ci_affine_clamp_to_alpha_premul_linear_to_srgb_unpremul_asgDownV_nearest')profile=147;
    else if(luma)profile=luma;
    else if(tile>=0)profile=138+tile;
    else{
      const entry=new TextEncoder().encode(name);
      check(entry.length>0&&entry.length<=16,'unsupported kernel');
      const ptr=api.reserve(entry.length);
      check(ptr,'kernel memory');
      new Uint8Array(api.memory.buffer,ptr,entry.length).set(entry);
      profile=api.image_profile();
    }
    check(profile,'unsupported kernel');
    const {code}=compile(cmd.compiler,cmd.objects.get(u64(v,24)),profile,bytes.subarray(at,at+count*40));
    // QuartzCore stages a 32x32 imageblock with a two-texel halo on
    // every side of the half-size tile, using 20x20 Metal threads.
    const limit=tile===0?400:Math.min(u32(v,52)||256,256);
    cmd.objects.set(id,{kind:'compute',size:0,code,limit,luma,uniformBytes:profile===146?196:profile===147?164:128,tile:tile>=0?profile:0,formats:new Map()});
    out.setBigUint64(32,BigInt(id),true);
    out.setBigUint64(40,BigInt(limit),true);
    out.setUint32(56,Math.min(limit,32),true);
    cmd.log('Translated guest compute kernel '+name);
  }catch(e){
    out.setUint32(68,1,true);
    cmd.log('Compute pipeline rejected: '+name.replace(/[^a-zA-Z0-9._]/g,'?').slice(0,72)+' ('+e.message+')');
  }
  return reply;
}

// These image kernels use only thread_position_in_grid. Preserve the exact grid,
// including partial threadgroups, when mapping it onto 8x8 workgroups.
function specialize(gpu,kernel,format){
  if(kernel.formats.has(format))return kernel.formats.get(format);
  const grid=Math.ceil(kernel.uniformBytes/16);
  const declarations=addressWGSL+`
@group(0) @binding(0) var<uniform> metalData:array<vec4u,${grid+1}>;
@group(0) @binding(1) var sourceTexture:texture_2d<f32>;
@group(0) @binding(2) var imageSampler:sampler;
@group(0) @binding(3) var destination:texture_storage_2d<${format},write>;
fn sampleSource(pos:vec2f)->vec4f {
  var uv=pos;
  if(metalData[${grid}].z==0u){uv=pos/vec2f(textureDimensions(sourceTexture));}
  let flags=metalData[${grid}].w;
  let c=textureSampleLevel(sourceTexture,imageSampler,metalUV(uv,flags),0.0);
  return metalBorder(c,uv,textureDimensions(sourceTexture),flags);
}
@compute @workgroup_size(8,8,1) fn main(@builtin(global_invocation_id) gid:vec3u) {
  if(all(gid.xy<metalData[${grid}].xy)){airImage(gid.xy);}
}`;
  const module=gpu.createShaderModule({label:'Guest MPSImage',code:declarations+kernel.code});
  const result=gpu.createComputePipeline({layout:'auto',compute:{module,entryPoint:'main'}});
  kernel.formats.set(format,result);
  return result;
}

// Single- and two-channel normalized targets and BGRA are common in MPS.
// WebGPU storage bindings only support some attachment formats. Convert in
// GPU order on both sides of the dispatch to preserve untouched pixels,
// including kernels with an offset destination or a partial last group.
const intermediates=new Map([
  ['r8unorm','rgba8unorm'],['rg8unorm','rgba8unorm'],['bgra8unorm','rgba8unorm'],
  ['r16float','rgba16float'],['rg16float','rgba16float']
]);
const channelShader=`
@group(0) @binding(0) var source:texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) n:u32)->@builtin(position) vec4f {
  let p = array<vec2f,3>(vec2f(-1,-1),vec2f(-1,3),vec2f(3,-1));
  return vec4f(p[n],0,1);
}
@fragment fn fs(@builtin(position) p:vec4f)->@location(0) vec4f {
  return textureLoad(source,vec2i(p.xy),0);
}`;
function convert(cmd,encoder,src,dst){
  const {gpu}=cmd;
  const pipelines=cmd.conversions??=new Map();
  if(!pipelines.has(dst.format)){
    const module=gpu.createShaderModule({label:'Metal texture channels',code:channelShader});
    pipelines.set(dst.format,gpu.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},
      fragment:{module,entryPoint:'fs',targets:[{format:dst.format}]}}));
  }
  const pipe=pipelines.get(dst.format);
  const group=gpu.createBindGroup({layout:pipe.getBindGroupLayout(0),
    entries:[{binding:0,resource:gpuView(src)}]});
  const pass=encoder.beginRenderPass({colorAttachments:[{view:gpuView(dst),
    loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});
  pass.setPipeline(pipe);pass.setBindGroup(0,group);pass.draw(3);pass.end();
}

export class Compute{
  constructor(v,cmd,get,encoder,scratch,sync,reserve){
    check(!v.byteLength||v.byteLength===8&&!u32(v,0)&&!(u32(v,4)&~1),'compute pass');
    Object.assign(this,{cmd,get,encoder,scratch,sync,reserve});
    this.buffers=[];this.textures=[];this.samplers=[];
    this.pixels=0;
  }
  op(op,v,dirty){
    const q=i=>u64(v,i*8),obj=i=>this.cmd.objects.get(q(i));
    switch(op){
      case 8209:case 8210:
        residency(op,v,this.cmd.objects);break;
      case 8192:
        check(v.byteLength===8&&obj(0)?.kind==='compute','compute pipeline');
        this.kernel=obj(0);break;
      case 8193:{
        const pair=this.buffers[q(1)];
        check(v.byteLength===16&&pair,'compute buffer offset');
        pair[1]=q(0);break;
      }
      case 8199:case 8200:
        bindSamplers(this.cmd,v,this.samplers,op===8200);break;
      case 8195:case 8198:{
        const stride=op===8195?2:1,first=q(0),n=q(1);
        const limit=op===8195?31:128;
        check(first+n<=limit&&v.byteLength===16+8*stride*n,'compute slots');
        for(let i=0;i<n;i++){
          const index=first+i,at=2+stride*i;
          if(op===8195)this.buffers[index]=[q(at),q(at+1)];
          else this.textures[index]=obj(at);
        }
        break;
      }
      case 8197:
        check(v.byteLength===16&&q(1)<128,'compute texture');
        this.textures[q(1)]=obj(0);break;
      // Every image dispatch has its own WebGPU pass in the same command
      // encoder, including dispatches separated by an explicit barrier.
      case 8211:{
        const n=q(0);
        check(n<=256&&v.byteLength===8+n*16,'barrier length');
        for(let i=0;i<n;i++){
          const resource=obj(2+i*2);
          check(resource&&resource.kind===[null,'buffer','texture'][q(1+i*2)],'barrier resource');
        }
        break;
      }
      case 8212:
        check(v.byteLength===8&&q(0)>0&&q(0)<=3,'compute barrier scope');break;
      case 8213:case 8214:
        check(v.byteLength===8&&obj(0)?.kind==='fence','compute fence');break;
      case 8201:
        check(v.byteLength===16&&!q(1)&&q(0)<=16384,'threadgroup memory');
        this.groupBytes=q(0);break;
      case 8204:
        check(v.byteLength===16&&q(0)>0&&q(1)>0&&q(0)*q(1)<=4096,'imageblock dimensions');
        this.block=[q(0),q(1)];break;
      case 8205:case 8207:{
        check(this.kernel&&v.byteLength===48&&q(2)===1&&q(5)===1&&
          q(3)>0&&q(4)>0&&(this.kernel.tile===138?q(3)===20&&q(4)===20:q(3)*q(4)<=this.kernel.limit),'compute threads');
        const w=q(0)*(op===8205?q(3):1),h=q(1)*(op===8205?q(4):1);
        this.pixels+=w*h;
        check(w>0&&h>0&&w<=8192&&h<=8192&&this.pixels<=16<<20,'image grid');
        if(this.kernel.luma)return dispatchLuma(this,w,h,q(3),q(4));
        if(this.kernel.tile)return dispatchTile(this,[Math.ceil(w/q(3)),Math.ceil(h/q(4)),q(3),q(4)],dirty);
        this.dispatch(w,h);break;
      }
      default:throw Error('unsupported compute op '+op);
    }
  }
  dispatch(w,h){
    const {gpu}=this.cmd,[dst,src]=this.textures,sampler=this.samplers[0];
    check(dst?.kind==='texture'&&!dst.volume&&(dst.slices??1)===1&&dst.samples===1&&(storageFormats.has(dst.format)||intermediates.has(dst.format))&&dst.mips===1&&
      src?.kind==='texture'&&!src.volume&&(src.slices??1)===1&&src.samples===1&&src!==dst&&src.mips===1&&(src.glass||intermediates.has(src.format)),
      'compute texture formats '+src?.format+' / '+dst?.format);
    check(sampler?.kind==='sampler'&&this.buffers[0],'compute arguments');
    this.sync(src,false);this.sync(dst,false);
    let output=dst;
    const format=intermediates.get(dst.format)||
      (dst.format==='rgba8unorm'&&dst.allocation?.format==='rgba8unorm-srgb'?'rgba8unorm':null);
    if(format){
      const size=[dst.width,dst.height];
      // Conversion back to the destination ends before the next dispatch.
      const pool=this.scratch.intermediates??=new Map();
      const key=[format,...size].join('/');
      if(!pool.has(key)){
        this.reserve(dst.width*dst.height*(format==='rgba8unorm'?4:8));
        const usage=GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT;
        const handle=gpu.createTexture({size,format,usage});
        this.scratch.push(handle);
        pool.set(key,{format,handle});
      }
      output=pool.get(key);
      convert(this.cmd,this.encoder,dst,output);
    }
    const pipeline=specialize(gpu,this.kernel,output.format);
    const [id,at]=this.buffers[0];
    const bytes=this.kernel.uniformBytes,grid=Math.ceil(bytes/16)*16;
    this.reserve(grid+16);
    const uniform=gpu.createBuffer({size:grid+16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    this.scratch.push(uniform);
    gpu.queue.writeBuffer(uniform,grid,new Uint32Array([w,h,Number(sampler.normalized),samplingMode(sampler,src)]));
    this.encoder.copyBufferToBuffer(this.get(id,at,bytes),at,uniform,0,bytes);
    const group=gpu.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
      {binding:0,resource:{buffer:uniform}},{binding:1,resource:filteredMip(this,src,0)},
      {binding:2,resource:sampler.state},{binding:3,resource:gpuView(output)}
    ]});
    const pass=this.encoder.beginComputePass();
    pass.setPipeline(pipeline);pass.setBindGroup(0,group);
    pass.dispatchWorkgroups(Math.ceil(w/8),Math.ceil(h/8));pass.end();
    if(output!==dst)convert(this.cmd,this.encoder,output,dst);
    this.sync(dst,true);
  }
}
