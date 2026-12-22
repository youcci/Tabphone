import {dispatchLuma} from './metal-luma.mjs';
import {addressWGSL,samplingMode} from './metal-sampling.mjs';
import {tileKernels,dispatchTile} from './metal-tile.mjs';
import {bindSamplers} from './metal-state.mjs';
import {gpuView,filteredMip,pipelineLayout0} from './metal-view.mjs';
import {check,residency,view,u32,u64} from './metal-wire.mjs';
import {compile,compileGeneric,storageFormats} from './metal-pipeline.mjs';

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
    const ciProfiles=new Map([
      ['ci_clampRect_premul_srgb_to_linear_unpremul_swizzle_argb',[145,128,1]],
      ['ci_asgDownH_affine_nearest',[146,196,1]],
      ['ci_affine_clamp_to_alpha_premul_linear_to_srgb_unpremul_asgDownV_nearest',[147,164,1]],
      ['ci_premul_srgb_to_linear_unpremul',[150,128,1]],
      ['ci_betterDown2',[151,128,1]],
      ['ci_affine_clampRect_blendWithMaskB0_srgb_noop_premul_srgb_to_linear_unpremul',[152,176,2]],
      ['ci_affine_clamp_to_alpha_premul_linear_to_srgb_unpremul_blendWithMaskB0_affine_premul_srgb_to_linear_unpremul',[153,192,2]],
      ['ci_maskedVariableBlur_affine',[154,640,8]],
    ]);
    const ci=ciProfiles.get(name);
    let genericMeta=null,code;
    if(ci)profile=ci[0];
    else if(luma)profile=luma;
    else if(tile>=0)profile=138+tile;
    else{
      const entry=new TextEncoder().encode(name);
      if(entry.length>0&&entry.length<=16){
        const ptr=api.reserve(entry.length);
        check(ptr,'kernel memory');
        new Uint8Array(api.memory.buffer,ptr,entry.length).set(entry);
        profile=api.image_profile();
      }
    }
    const lib=cmd.objects.get(u64(v,24));
    const constBytes=bytes.subarray(at,at+count*40);
    if(profile){
      ({code}=compile(cmd.compiler,lib,profile,constBytes));
    }else if(typeof api.compile_generic_compute==='function'){
      const {code:raw}=compileGeneric(api,lib,name,constBytes);
      const nl=raw.indexOf('\n');
      check(raw.startsWith('//META ')&&nl>7,'generic compute metadata');
      genericMeta=JSON.parse(raw.slice(7,nl));
      code=raw.slice(nl+1);
      const maxSbufs=cmd.gpu?.limits?.maxStorageBuffersPerShaderStage;
      if(maxSbufs&&genericMeta.buffers.length>maxSbufs){
        throw Error('generic compute storage buffer limit '+genericMeta.buffers.length+'/'+maxSbufs);
      }
    }else{
      check(false,'unsupported kernel');
    }
    // QuartzCore stages a 32x32 imageblock with a two-texel halo on
    // every side of the half-size tile, using 20x20 Metal threads.
    const limit=tile===0?400:Math.min(u32(v,52)||256,256);
    const kernel={kind:'compute',size:0,code,limit,luma,uniformBytes:ci?ci[1]:128,sources:ci?ci[2]:1,tile:tile>=0?profile:0,generic:genericMeta,formats:new Map()};
    cmd.objects.set(id,kernel);
    // Async pre-warm the two dominant storage formats off the encode hot path.
    if(!luma&&tile<0&&!genericMeta&&cmd.gpu?.createComputePipelineAsync){
      for(const fmt of ['rgba8unorm','rgba16float'])prewarmSpecialize(cmd.gpu,kernel,fmt);
    }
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

function buildSpecializeCode(kernel,format){
  const grid=Math.ceil(kernel.uniformBytes/16),sources=kernel.sources||1;
  if(sources===1){
    return addressWGSL+`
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
}`+kernel.code;
  }
  let bindings='',samplers='';
  for(let i=0;i<sources;i++){
    bindings+=`
@group(0) @binding(${10+i*2}) var srcTex${i}:texture_2d<f32>;
@group(0) @binding(${11+i*2}) var srcSmp${i}:sampler;`;
    samplers+=`
fn sampleSource${i}(pos:vec2f)->vec4f {
  var uv=pos;
  if(metalData[${grid+1+i}].x==0u){uv=pos/vec2f(textureDimensions(srcTex${i}));}
  let flags=metalData[${grid+1+i}].y;
  let c=textureSampleLevel(srcTex${i},srcSmp${i},metalUV(uv,flags),0.0);
  return metalBorder(c,uv,textureDimensions(srcTex${i}),flags);
}`;
  }
  return addressWGSL+`
@group(0) @binding(0) var<uniform> metalData:array<vec4u,${grid+1+sources}>;
@group(0) @binding(3) var destination:texture_storage_2d<${format},write>;${bindings}${samplers}
@compute @workgroup_size(8,8,1) fn main(@builtin(global_invocation_id) gid:vec3u) {
  if(all(gid.xy<metalData[${grid}].xy)){airImage(gid.xy);}
}`+kernel.code;
}

function prewarmSpecialize(gpu,kernel,format){
  if(kernel.formats.has(format))return;
  try{
    const module=gpu.createShaderModule({label:'Guest MPSImage',code:buildSpecializeCode(kernel,format)});
    gpu.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}})
      .then(p=>{if(!kernel.formats.has(format))kernel.formats.set(format,p);})
      .catch(()=>{});
  }catch{}
}

// These image kernels use only thread_position_in_grid. Preserve the exact grid,
// including partial threadgroups, when mapping it onto 8x8 workgroups.
function specialize(gpu,kernel,format){
  if(kernel.formats.has(format))return kernel.formats.get(format);
  const module=gpu.createShaderModule({label:'Guest MPSImage',code:buildSpecializeCode(kernel,format)});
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
export function prewarmChannelPipelines(gpu,owner){
  if(!gpu?.createRenderPipelineAsync)return;
  const pipelines=owner.conversions??=new Map();
  try{
    const module=gpu.createShaderModule({label:'Metal texture channels',code:channelShader});
    for(const format of ['rgba8unorm','bgra8unorm','rgba16float','r8unorm']){
      if(pipelines.has(format))continue;
      gpu.createRenderPipelineAsync({layout:'auto',vertex:{module,entryPoint:'vs'},
        fragment:{module,entryPoint:'fs',targets:[{format}]}})
        .then(p=>{if(!pipelines.has(format))pipelines.set(format,p);})
        .catch(()=>{});
    }
  }catch{}
}
function convert(cmd,encoder,src,dst){
  const {gpu}=cmd;
  const owner=cmd.memory?.device??cmd;
  const pipelines=owner.conversions??=new Map();
  if(!pipelines.has(dst.format)){
    const module=gpu.createShaderModule({label:'Metal texture channels',code:channelShader});
    pipelines.set(dst.format,gpu.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},
      fragment:{module,entryPoint:'fs',targets:[{format:dst.format}]}}));
  }
  const pipe=pipelines.get(dst.format);
  const group=gpu.createBindGroup({layout:pipelineLayout0(pipe),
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
        check(this.kernel&&v.byteLength===48&&
          q(3)>0&&q(4)>0&&q(5)>0&&
          (this.kernel.generic?(q(3)*q(4)*q(5)<=this.kernel.limit):
            (q(2)===1&&q(5)===1&&(this.kernel.tile===138?q(3)===20&&q(4)===20:q(3)*q(4)<=this.kernel.limit))),'compute threads');
        const gx=q(0),gy=q(1),gz=q(2),tx=q(3),ty=q(4),tz=q(5);
        const w=gx*(op===8205?tx:1),h=gy*(op===8205?ty:1),d=gz*(op===8205?tz:1);
        this.pixels+=w*h*d;
        check(w>0&&h>0&&d>0&&w<=65536&&h<=8192&&d<=1024&&this.pixels<=16<<20,'image grid');
        if(this.kernel.luma)return dispatchLuma(this,w,h,tx,ty);
        if(this.kernel.tile)return dispatchTile(this,[Math.ceil(w/tx),Math.ceil(h/ty),tx,ty],dirty);
        if(this.kernel.generic)return this.dispatchGeneric(w,h,d,tx,ty,tz);
        this.dispatch(w,h);break;
      }
      case 8206:{
        const isGeneric=!!this.kernel?.generic;
        check(this.kernel&&!this.kernel.luma&&!this.kernel.tile&&v.byteLength===40&&q(1)%4===0&&
          q(2)>0&&q(3)>0&&q(4)>0&&(isGeneric?q(2)*q(3)*q(4)<=this.kernel.limit:q(4)===1&&q(2)*q(3)<=this.kernel.limit),'indirect compute dispatch');
        const indirect={buffer:this.get(q(0),q(1),12,false,true),offset:q(1)};
        if(isGeneric){
          this.dispatchGeneric(0xffffffff,0xffffffff,0xffffffff,q(2),q(3),q(4),indirect);
          break;
        }
        const dst=this.textures[0];
        check(dst?.kind==='texture','indirect compute destination');
        this.dispatch(dst.width,dst.height,indirect);
        break;
      }
      default:throw Error('unsupported compute op '+op);
    }
  }
  dispatch(w,h,indirect=null){
    const {gpu}=this.cmd,dst=this.textures[0],sources=this.kernel.sources||1;
    check(dst?.kind==='texture'&&!dst.volume&&(dst.slices??1)===1&&dst.samples===1&&(storageFormats.has(dst.format)||intermediates.has(dst.format))&&dst.mips===1&&this.buffers[0],
      'compute destination format '+dst?.format);
    const srcs=[],smps=[];
    for(let i=0;i<sources;i++){
      const src=this.textures[1+i],sampler=this.samplers[i];
      check(src?.kind==='texture'&&!src.volume&&(src.slices??1)===1&&src.samples===1&&src!==dst&&src.mips===1&&(src.glass||intermediates.has(src.format)),
        'compute texture formats '+src?.format+' / '+dst?.format);
      check(sampler?.kind==='sampler','compute arguments');
      srcs.push(src);smps.push(sampler);
    }
    for(const src of srcs)this.sync(src,false);
    this.sync(dst,false);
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
    const extra=sources===1?16:(1+sources)*16;
    this.reserve(grid+extra);
    const uniform=gpu.createBuffer({size:grid+extra,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    this.scratch.push(uniform);
    if(sources===1){
      gpu.queue.writeBuffer(uniform,grid,new Uint32Array([w,h,Number(smps[0].normalized),samplingMode(smps[0],srcs[0])]));
    }else{
      const meta=new Uint32Array((1+sources)*4);
      meta[0]=w;meta[1]=h;
      for(let i=0;i<sources;i++){
        meta[(1+i)*4]=Number(smps[i].normalized);
        meta[(1+i)*4+1]=samplingMode(smps[i],srcs[i]);
      }
      gpu.queue.writeBuffer(uniform,grid,meta);
    }
    this.encoder.copyBufferToBuffer(this.get(id,at,bytes),at,uniform,0,bytes);
    const entries=[{binding:0,resource:{buffer:uniform}},{binding:3,resource:gpuView(output)}];
    if(sources===1){
      entries.push({binding:1,resource:filteredMip(this,srcs[0],0)},{binding:2,resource:smps[0].state});
    }else{
      for(let i=0;i<sources;i++){
        entries.push({binding:10+i*2,resource:filteredMip(this,srcs[i],0)},{binding:11+i*2,resource:smps[i].state});
      }
    }
    const group=gpu.createBindGroup({layout:pipelineLayout0(pipeline),entries});
    const pass=this.encoder.beginComputePass();
    pass.setPipeline(pipeline);pass.setBindGroup(0,group);
    if(indirect)pass.dispatchWorkgroupsIndirect(indirect.buffer,indirect.offset);
    else pass.dispatchWorkgroups(Math.ceil(w/8),Math.ceil(h/8));
    pass.end();
    if(output!==dst)convert(this.cmd,this.encoder,output,dst);
    this.sync(dst,true);
  }
  dispatchGeneric(w,h,d,tx,ty,tz,indirect=null){
    const {gpu}=this.cmd,meta=this.kernel.generic;
    const entries=[];
    const outputs=[];
    let key=`${tx}x${ty}x${tz}`;
    let srcCode=this.kernel.code
      .replaceAll('__WG_X__',String(tx))
      .replaceAll('__WG_Y__',String(ty))
      .replaceAll('__WG_Z__',String(tz));
    for(const [slot,writable] of meta.buffers){
      const pair=this.buffers[slot];
      check(pair,'generic compute buffer '+slot);
      const [id,at]=pair,b=this.cmd.objects.get(id);
      check(b?.kind==='buffer'&&at<b.size&&at%4===0,'generic compute buffer range '+slot);
      const len=Math.floor((b.size-at)/4)*4;
      check(len>0,'generic compute buffer size '+slot);
      const handle=this.get(id,at,len,!!writable);
      entries.push({binding:slot,resource:{buffer:handle,offset:at,size:len}});
    }
    for(const slot of meta.readTex){
      const t=this.textures[slot];
      check(t?.kind==='texture'&&!t.volume&&(t.slices??1)===1&&t.samples===1,'generic compute read texture '+slot);
      this.sync(t,false);
      entries.push({binding:32+slot,resource:filteredMip(this,t,0)});
    }
    for(const slot of meta.writeTex){
      const dst=this.textures[slot];
      check(dst?.kind==='texture'&&!dst.volume&&(dst.slices??1)===1&&dst.samples===1&&
        (storageFormats.has(dst.format)||intermediates.has(dst.format)),'generic compute write texture '+slot);
      this.sync(dst,false);
      let output=dst;
      const fmt=intermediates.get(dst.format)||
        (dst.format==='rgba8unorm'&&dst.allocation?.format==='rgba8unorm-srgb'?'rgba8unorm':null);
      if(fmt){
        const pool=this.scratch.intermediates??=new Map();
        const pk=[fmt,dst.width,dst.height].join('/');
        if(!pool.has(pk)){
          this.reserve(dst.width*dst.height*(fmt==='rgba8unorm'?4:8));
          const handle=gpu.createTexture({size:[dst.width,dst.height],format:fmt,
            usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT});
          this.scratch.push(handle);
          pool.set(pk,{format:fmt,handle});
        }
        output=pool.get(pk);
        convert(this.cmd,this.encoder,dst,output);
      }
      key+='/'+slot+':'+output.format;
      srcCode=srcCode.replaceAll(`__FMT_${slot}__`,output.format);
      entries.push({binding:64+slot,resource:gpuView(output)});
      outputs.push([dst,output]);
    }
    for(const slot of meta.samplers){
      const s=this.samplers[slot];
      check(s?.kind==='sampler','generic compute sampler '+slot);
      entries.push({binding:96+slot,resource:s.state});
    }
    this.reserve(16);
    const gridBuf=this.cmd.takeUniform(16);
    this.scratch.push(gridBuf);
    gpu.queue.writeBuffer(gridBuf,0,new Uint32Array([w,h,d,tx*ty*tz]));
    entries.push({binding:127,resource:{buffer:gridBuf}});
    let pipeline=this.kernel.formats.get(key);
    if(!pipeline){
      const module=gpu.createShaderModule({label:'Guest Generic Compute',code:srcCode});
      pipeline=gpu.createComputePipeline({layout:'auto',compute:{module,entryPoint:'main'}});
      this.kernel.formats.set(key,pipeline);
    }
    const group=gpu.createBindGroup({layout:pipelineLayout0(pipeline),entries});
    const pass=this.encoder.beginComputePass();
    pass.setPipeline(pipeline);pass.setBindGroup(0,group);
    if(indirect)pass.dispatchWorkgroupsIndirect(indirect.buffer,indirect.offset);
    else pass.dispatchWorkgroups(Math.ceil(w/tx),Math.ceil(h/ty),Math.ceil(d/tz));
    pass.end();
    for(const [dst,output] of outputs){
      if(output!==dst)convert(this.cmd,this.encoder,output,dst);
      this.sync(dst,true);
    }
  }
}
