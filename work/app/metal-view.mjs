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

export function gpuView(t,mip=0,count=t.mips,slice=0,fullDimension=false){
  const options={format:t.format,baseMipLevel:(t.baseMip??0)+mip,mipLevelCount:count};
  if(t.volume){
    options.dimension='3d';
  }else if(fullDimension&&(t.type===3||t.type===5||t.type===6)){
    options.dimension=t.type===5?'cube':t.type===6?'cube-array':'2d-array';
    options.baseArrayLayer=t.baseSlice??0;
    options.arrayLayerCount=t.slices??1;
  }else{
    check(slice<(t.slices??1),'texture slice range');
    options.dimension='2d';
    options.baseArrayLayer=(t.baseSlice??0)+slice;
    options.arrayLayerCount=1;
  }
  if(t.allocation&&t.format!==t.allocation.format){
    // Storage binding support differs between sRGB and linear formats.
    options.usage=GPUTextureUsage.TEXTURE_BINDING|(t.volume||t.astc?0:GPUTextureUsage.RENDER_ATTACHMENT);
  }
  return t.handle.createView(options);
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
    for(let i=0;i<t.mips;i++)
      render.reserve(Math.max(1,t.width>>i)*Math.max(1,t.height>>i)*slices*(color?8:4));
    dst=gpu.createTexture({size:[t.width,t.height,slices],format,mipLevelCount:t.mips,
      usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
    render.scratch.push(dst);
    pool.set(key,dst);
  }
  const result=slices>1?dst.createView({dimension:t.type===5?'cube':t.type===6?'cube-array':'2d-array',
    baseArrayLayer:0,arrayLayerCount:slices}):dst.createView();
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
  for(let slice=0;slice<slices;slice++){
    for(let mip=0;mip<t.mips;mip++){
      const bind=gpu.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[{binding:0,resource:gpuView(t,mip,1,slice)}]});
      const view=(t.mips===1&&slices===1)?result:dst.createView({dimension:'2d',baseMipLevel:mip,mipLevelCount:1,baseArrayLayer:slice,arrayLayerCount:1});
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
