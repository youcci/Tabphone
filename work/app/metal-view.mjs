import {check,u32,u64} from './metal-wire.mjs';

// A Metal view has an independent object lifetime but shares every write
// with its parent. Keep one allocation, heap placement and byte charge until
// the last view disappears. Subranges are relative to the immediate parent.
const twins=new Map([
  ['astc-4x4-unorm','astc-4x4-unorm-srgb'],['astc-4x4-unorm-srgb','astc-4x4-unorm'],
  ['astc-8x8-unorm','astc-8x8-unorm-srgb'],['astc-8x8-unorm-srgb','astc-8x8-unorm'],
  ['rgba8unorm','rgba8unorm-srgb'],['rgba8unorm-srgb','rgba8unorm'],
  ['bgra8unorm','bgra8unorm-srgb'],['bgra8unorm-srgb','bgra8unorm']
]);
export function compatibleViews(format){
  const other=twins.get(format);
  return other?[other]:[];
}
export function astcEdge(fmt){
  return fmt===186||fmt===204?4:fmt===194||fmt===212?8:0;
}

export function newTextureView(cmd,id,v,formats){
  const parent=cmd.objects.get(u64(v,24)),flags=u32(v,44),requested=u32(v,40);
  let format=formats.get(requested)?.[0];
  check(v.byteLength===72&&parent?.kind==='texture'&&flags<=3&&
    (!(flags&2)||flags===3&&u32(v,68)===0x05040302),'texture view descriptor');
  if(parent.softwareAstc){
    check(astcEdge(requested)===parent.astc,'ASTC view format');
    format=requested===186||requested===194?'rgba8unorm-srgb':'rgba8unorm';
  }
  check(!parent.xr&&format&&(parent.format===format||twins.get(parent.format)===format),'texture view format');
  const start=flags?u32(v,52):0,mips=flags?u32(v,56):parent.mips;
  const type=flags?u32(v,48):parent.type;
  const slice=flags?u32(v,60):0,slices=flags?u32(v,64):parent.slices;
  const compatible=type===parent.type||[2,3,5,6].includes(type)&&[2,3,5,6].includes(parent.type);
  check(mips>0&&start+mips<=parent.mips&&compatible&&slices>0&&slice+slices<=parent.slices&&
    (type===3||type===5&&slices===6||type===6&&slices%6===0||type!==5&&type!==6&&slices===1),
    'texture view range');
  const extent=n=>Math.max(1,n>>start);
  if(type===5||type===6)check(extent(parent.width)===extent(parent.height),'cube view');
  parent.allocation.refs++;
  cmd.objects.set(id,{...parent,type,format,slices,alphaOnly:u32(v,40)===1,baseSlice:parent.baseSlice+slice,
    glass:type===2&&([70,71,80,81,90,110,115].includes(requested)||!!astcEdge(requested)),baseMip:parent.baseMip+start,mips,
    width:extent(parent.width),height:extent(parent.height),depth:extent(parent.depth)});
}

const textureViews=new WeakMap();
const def2dViews=new WeakMap();
const defaultViews=new WeakMap();
const sampleViewsCache=new WeakMap();
const sampleBindCache=new WeakMap();
const pipelineLayouts=new WeakMap();
const dynLayoutCache=new WeakMap();
const dynBgCache=new WeakMap();
const viewTextures=new WeakMap();
const bound=new WeakSet();

function createView(handle,options){
  const v=handle.createView(options);
  if(v&&typeof v==='object')viewTextures.set(v,handle);
  return v;
}

const STAGE_VERT=typeof GPUShaderStage!=='undefined'?GPUShaderStage.VERTEX:1;
const STAGE_FRAG=typeof GPUShaderStage!=='undefined'?GPUShaderStage.FRAGMENT:2;

export function dynamicPipelineLayout(gpu,spec){
  if(!spec||!gpu||typeof gpu.createBindGroupLayout!=='function'||typeof gpu.createPipelineLayout!=='function')return null;
  let bySpec=dynLayoutCache.get(gpu);
  if(!bySpec){bySpec=new Map();dynLayoutCache.set(gpu,bySpec);}
  let cached=bySpec.get(spec);
  if(cached)return cached;
  const entries=[{binding:0,visibility:STAGE_VERT|STAGE_FRAG,buffer:{type:'uniform',hasDynamicOffset:true}}];
  if(spec==='path'){
    // Path blit/clear uses binding 0 (uniform buffer) only.
  }else if(spec==='luma'){
    entries.push(
      {binding:1,visibility:STAGE_FRAG,texture:{sampleType:'float'}},
      {binding:2,visibility:STAGE_FRAG,sampler:{type:'filtering'}},
      {binding:3,visibility:STAGE_FRAG,texture:{sampleType:'unfilterable-float'}},
    );
  }else if(spec==='blur'){
    entries.push(
      {binding:1,visibility:STAGE_FRAG,texture:{sampleType:'float'}},
      {binding:2,visibility:STAGE_FRAG,sampler:{type:'filtering'}},
    );
  }else if(spec==='brim:111'){
    entries.push(
      {binding:1,visibility:STAGE_FRAG,texture:{sampleType:'unfilterable-float'}},
    );
  }else if(spec==='brim:2'){
    entries.push(
      {binding:1,visibility:STAGE_FRAG,texture:{sampleType:'unfilterable-float'}},
      {binding:2,visibility:STAGE_FRAG,texture:{sampleType:'uint'}},
    );
  }else if(spec==='mat:115'){
    entries.push(
      {binding:1,visibility:STAGE_FRAG,texture:{sampleType:'unfilterable-float'}},
    );
  }else if(spec==='mat:114'){
    entries.push(
      {binding:1,visibility:STAGE_FRAG,texture:{sampleType:'float'}},
      {binding:2,visibility:STAGE_FRAG,texture:{sampleType:'float'}},
      {binding:3,visibility:STAGE_FRAG,sampler:{type:'filtering'}},
    );
  }else if(spec==='mat:117'){
    entries.push(
      {binding:1,visibility:STAGE_FRAG,texture:{sampleType:'float'}},
      {binding:2,visibility:STAGE_FRAG,texture:{sampleType:'float'}},
      {binding:3,visibility:STAGE_FRAG,sampler:{type:'filtering'}},
      {binding:4,visibility:STAGE_FRAG,sampler:{type:'filtering'}},
      {binding:5,visibility:STAGE_FRAG,texture:{sampleType:'float'}},
      {binding:6,visibility:STAGE_FRAG,sampler:{type:'filtering'}},
    );
  }else if(spec==='glass:0'||spec==='glass:1'){
    entries.push({binding:1,visibility:STAGE_FRAG,texture:{sampleType:'float'}});
    if(spec==='glass:0')entries.push({binding:2,visibility:STAGE_FRAG,texture:{sampleType:'float'}});
    entries.push({binding:3,visibility:STAGE_FRAG,sampler:{type:'filtering'}});
  }else if(spec.startsWith('fixed:')){
    const mask=Number(spec.slice(6));
    if(mask&1)entries.push(
      {binding:1,visibility:STAGE_FRAG,texture:{sampleType:'float'}},
      {binding:2,visibility:STAGE_FRAG,sampler:{type:'filtering'}},
    );
    if(mask&2)entries.push({binding:3,visibility:STAGE_FRAG,texture:{sampleType:'unfilterable-float'}});
    if(mask&4)entries.push(
      {binding:4,visibility:STAGE_FRAG,texture:{sampleType:'float'}},
      {binding:5,visibility:STAGE_FRAG,sampler:{type:'filtering'}},
    );
    if(mask&8)entries.push(
      {binding:6,visibility:STAGE_FRAG,texture:{sampleType:'float'}},
      {binding:7,visibility:STAGE_FRAG,sampler:{type:'filtering'}},
    );
    if(mask&16)entries.push({binding:8,visibility:STAGE_FRAG,texture:{sampleType:'unfilterable-float'}});
    if(mask&32)entries.push({binding:9,visibility:STAGE_FRAG,buffer:{type:'read-only-storage'}});
  }else{
    return null;
  }
  const bgl=gpu.createBindGroupLayout({entries});
  const pipelineLayout=gpu.createPipelineLayout({bindGroupLayouts:[bgl]});
  cached={bgl,pipelineLayout,spec};
  bySpec.set(spec,cached);
  return cached;
}

// Name the first thing that was new. A resource bound before, but never in
// this combination, counts as bgMissResource, and so do storage buffers.
function missReason(resource){
  if(resource.buffer||bound.has(resource))return 'bgMissResource';
  const texture=viewTextures.get(resource);
  return !texture?'bgMissSampler':bound.has(texture)?'bgMissView':'bgMissTexture';
}
function countMiss(profile,reason,entries){
  profile.bindGroupCacheMisses=(profile.bindGroupCacheMisses||0)+1;
  profile[reason]=(profile[reason]||0)+1;
  for(let i=1;i<entries.length;i++){
    const r=entries[i].resource,texture=viewTextures.get(r);
    if(r&&typeof r==='object')bound.add(r);
    if(texture)bound.add(texture);
  }
}

export function cachedDynamicBindGroup(gpu,bgl,uniforms,size,entries,profile){
  let reason;
  let byLayout=dynBgCache.get(uniforms);
  if(!byLayout){byLayout=new WeakMap();dynBgCache.set(uniforms,byLayout);reason='bgMissUniform';}
  let bySize=byLayout.get(bgl);
  if(!bySize){bySize=new Map();byLayout.set(bgl,bySize);reason??='bgMissLayout';}
  let node=bySize.get(size);
  if(!node){node={bg:null,next:null};bySize.set(size,node);reason??='bgMissSize';}
  for(let i=1;i<entries.length;i++){
    const raw=entries[i].resource;
    const key=(raw&&typeof raw==='object'&&raw.buffer)?raw.buffer:raw;
    if(!key||typeof key!=='object'){
      if(profile)countMiss(profile,reason??'bgMissResource',entries);
      return gpu.createBindGroup({layout:bgl,entries});
    }
    let nextMap=node.next;
    if(!nextMap){nextMap=new WeakMap();node.next=nextMap;}
    let child=nextMap.get(key);
    if(!child){child={bg:null,next:null};nextMap.set(key,child);reason??=missReason(raw);}
    node=child;
  }
  if(node.bg){
    if(profile)profile.bindGroupCacheHits=(profile.bindGroupCacheHits||0)+1;
    return node.bg;
  }
  const bg=gpu.createBindGroup({layout:bgl,entries});
  node.bg=bg;
  if(profile)countMiss(profile,reason??'bgMissResource',entries);
  return bg;
}

export function clearTextureViews(handle){
  if(handle&&typeof handle==='object'){
    textureViews.delete(handle);
    def2dViews.delete(handle);
    defaultViews.delete(handle);
    sampleViewsCache.delete(handle);
  }
}

// WebGPU promises zeros in a new texture, but a reused one still holds its
// last owner's pixels. allocation.stale has a bit for every such mip level.
export function clearStale(encoder,allocation,levels=~0){
  for(let mip=0;mip<allocation.mips;mip++)if(allocation.stale&levels&1<<mip)
    encoder.beginRenderPass({colorAttachments:[{view:gpuView(allocation,mip,1),loadOp:'clear',storeOp:'store',
      clearValue:[0,0,0,0]}]}).end();
}
// The command buffer writes this whole level before anything can read it.
export function replaceMip(t,mip=0){
  if(t.allocation?.stale)t.allocation.stale&=~(1<<(t.baseMip??0)+mip);
}

export function defaultTextureView(handle){
  if(handle&&typeof handle==='object'){
    let v=defaultViews.get(handle);
    if(!v){
      v=createView(handle);
      defaultViews.set(handle,v);
    }
    return v;
  }
  return handle.createView();
}

export function pipelineLayout0(pipeline){
  if(pipeline&&typeof pipeline==='object'){
    let l=pipelineLayouts.get(pipeline);
    if(!l){
      l=pipeline.getBindGroupLayout(0);
      pipelineLayouts.set(pipeline,l);
    }
    return l;
  }
  return pipeline.getBindGroupLayout(0);
}

export function gpuView(t,mip=0,count=t.mips,slice=0,fullDimension=false){
  const handle=t.handle;
  const baseMip=(t.baseMip??0)+mip;
  const baseSlice=(t.baseSlice??0)+slice;
  // Fast zero-allocation path for the 98% default 2D view case.
  // Require count === allocation.mips so a mip-0 MTLTextureView (mips=1) never
  // ping-pongs def2dViews against its mipmapped parent texture (e.g. mips=6).
  if(handle&&typeof handle==='object'&&!t.volume&&!fullDimension&&
     !(t.allocation&&t.format!==t.allocation.format)&&baseMip===0&&baseSlice===0&&count===(t.allocation?.mips??t.mips)&&slice===0){
    const hit=def2dViews.get(handle);
    if(hit&&hit.format===t.format&&hit.count===count)return hit.view;
    check(slice<(t.slices??1),'texture slice range');
    const view=createView(handle,{format:t.format,baseMipLevel:0,mipLevelCount:count,dimension:'2d',baseArrayLayer:0,arrayLayerCount:1});
    def2dViews.set(handle,{format:t.format,count,view});
    return view;
  }
  let dim,baseLayer=0,layerCount=1;
  if(t.volume){
    dim='3d';
  }else if(fullDimension&&(t.type===3||t.type===5||t.type===6)){
    dim=t.type===5?'cube':t.type===6?'cube-array':'2d-array';
    baseLayer=t.baseSlice??0;
    layerCount=t.slices??1;
  }else{
    check(slice<(t.slices??1),'texture slice range');
    dim='2d';
    baseLayer=baseSlice;
  }
  const usage=(t.allocation&&t.format!==t.allocation.format)
    ?(GPUTextureUsage.TEXTURE_BINDING|(t.volume||t.astc?0:GPUTextureUsage.RENDER_ATTACHMENT))
    :0;
  if(handle&&typeof handle==='object'){
    let byKey=textureViews.get(handle);
    const key=`${t.format}|${baseMip}|${count}|${dim}|${baseLayer}|${layerCount}|${usage}`;
    if(byKey){
      const hit=byKey.get(key);
      if(hit)return hit;
    }else{
      byKey=new Map();
      textureViews.set(handle,byKey);
    }
    const options={format:t.format,baseMipLevel:baseMip,mipLevelCount:count,dimension:dim};
    if(dim!=='3d'){
      options.baseArrayLayer=baseLayer;
      options.arrayLayerCount=layerCount;
    }
    if(usage)options.usage=usage;
    const v=createView(handle,options);
    if(byKey.size>=64)byKey.delete(byKey.keys().next().value);
    byKey.set(key,v);
    return v;
  }
  const options={format:t.format,baseMipLevel:baseMip,mipLevelCount:count,dimension:dim};
  if(dim!=='3d'){
    options.baseArrayLayer=baseLayer;
    options.arrayLayerCount=layerCount;
  }
  if(usage)options.usage=usage;
  return handle.createView(options);
}

// Blits and writes keep Metal's native bytes. A8 samples put red into
// alpha. RGBA16Unorm supports textureLoad but cannot use WebGPU's linear
// sampler. Convert to filterable half-floats in command-buffer order.
// Cache the result only within this pass, after prior writes have run.
export function sampledView(render,t){
  const color=t.format==='rgba16unorm';
  if(!t.alphaOnly&&!color)return gpuView(t);
  const views=render.sampleViews??=new Map();
  if(views.has(t))return views.get(t);
  const {cmd,encoder}=render,{gpu}=cmd;
  check(t.samples===1&&!t.volume,'sample view');
  const format=color?'rgba16float':'rgba8unorm';
  const slices=t.slices??1;
  // All earlier passes in the command buffer have finished sampling when
  // this expansion executes. Distinct inputs in one pass must stay distinct.
  const pool=render.scratch.sampleTextures??=new Map();
  const counts=render.sampleCounts??=new Map();
  const extent=[format,t.width,t.height,t.mips,slices].join('/');
  const index=counts.get(extent)??0;
  counts.set(extent,index+1);
  const key=extent+'/'+index;
  let dst=pool.get(key);
  if(!dst){
    let totalBytes=0;
    for(let i=0;i<t.mips;i++){
      const mipBytes=Math.max(1,t.width>>i)*Math.max(1,t.height>>i)*slices*(color?8:4);
      totalBytes+=mipBytes;
      render.reserve(mipBytes);
    }
    if(cmd.getRenderSampleTex){
      const res=cmd.getRenderSampleTex(key,format,t.width,t.height,t.mips,slices,totalBytes,render.scratch);
      dst=res.tex;
      if(!res.persistent)render.scratch.push(dst);
    }else{
      dst=cmd.takeSampleTex
        ?cmd.takeSampleTex(format,t.width,t.height,t.mips,slices,totalBytes)
        :gpu.createTexture({size:[t.width,t.height,slices],format,mipLevelCount:t.mips,
          usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
      render.scratch.push(dst);
    }
    pool.set(key,dst);
  }
  let result;
  if(slices>1){
    const dim=t.type===5?'cube':t.type===6?'cube-array':'2d-array';
    let byKey=sampleViewsCache.get(dst);
    if(!byKey){byKey=new Map();sampleViewsCache.set(dst,byKey);}
    const vkey=dim+'/'+slices;
    result=byKey.get(vkey);
    if(!result){
      result=createView(dst,{dimension:dim,baseArrayLayer:0,arrayLayerCount:slices});
      byKey.set(vkey,result);
    }
  }else{
    result=defaultTextureView(dst);
  }
  const pipelines=cmd.samplePipelines??=new Map();
  if(!pipelines.has(format)){
    const module=gpu.createShaderModule({code:`
@group(0) @binding(0) var src:texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) n:u32)->@builtin(position) vec4f {
  let p=array<vec2f,3>(vec2f(-1,-1),vec2f(-1,3),vec2f(3,-1));
  return vec4f(p[n],0,1);
}
@fragment fn fs(@builtin(position) p:vec4f)->@location(0) vec4f {
  let pixel=textureLoad(src,vec2i(p.xy),0);
  return ${color?'pixel':'vec4f(0,0,0,pixel.r)'};
}`});
    pipelines.set(format,gpu.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},
      fragment:{module,entryPoint:'fs',targets:[{format}]}}));
  }
  const pipe=pipelines.get(format);
  let binds=sampleBindCache.get(pipe);
  if(!binds){binds=new WeakMap();sampleBindCache.set(pipe,binds);}
  for(let slice=0;slice<slices;slice++){
    for(let mip=0;mip<t.mips;mip++){
      const srcView=gpuView(t,mip,1,slice);
      let bind=binds.get(srcView);
      if(!bind){
        bind=gpu.createBindGroup({layout:pipelineLayout0(pipe),entries:[{binding:0,resource:srcView}]});
        binds.set(srcView,bind);
      }
      let view;
      if(t.mips===1&&slices===1){
        view=result;
      }else{
        let byKey=sampleViewsCache.get(dst);
        if(!byKey){byKey=new Map();sampleViewsCache.set(dst,byKey);}
        const mkey='2d/'+mip+'/'+slice;
        view=byKey.get(mkey);
        if(!view){
          view=dst.createView({dimension:'2d',baseMipLevel:mip,mipLevelCount:1,baseArrayLayer:slice,arrayLayerCount:1});
          byKey.set(mkey,view);
        }
      }
      const pass=encoder.beginRenderPass({colorAttachments:[{view,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});
      pass.setPipeline(pipe);pass.setBindGroup(0,bind);pass.draw(3);pass.end();
    }
  }
  views.set(t,result);return result;
}

// Mip generation and imageblock dispatches may update the same allocation
// between draws. Always refresh the requested mip before sampling it.
export function filteredMip({cmd,encoder,scratch,reserve},t,mip,slice=0){
  if(t.format!=='rgba16unorm')return gpuView(t,mip,1,slice);
  return sampledView({cmd,encoder,scratch,reserve},{...t,baseMip:(t.baseMip??0)+mip,mips:1,
    baseSlice:(t.baseSlice??0)+slice,slices:1,width:Math.max(1,t.width>>mip),height:Math.max(1,t.height>>mip)});
}
