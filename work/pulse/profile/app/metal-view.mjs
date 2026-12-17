import {check,u32,u64} from './metal-wire.mjs';

// A Metal view has an independent object lifetime but shares every write
// with its parent. Keep one allocation, heap placement and byte charge until
// the last view disappears. Subranges are relative to the immediate parent.
const twins=new Map([
  ['astc-4x4-unorm','astc-4x4-unorm-srgb'],['astc-4x4-unorm-srgb','astc-4x4-unorm'],
  ['rgba8unorm','rgba8unorm-srgb'],['rgba8unorm-srgb','rgba8unorm'],
  ['bgra8unorm','bgra8unorm-srgb'],['bgra8unorm-srgb','bgra8unorm']
]);
export function compatibleViews(format){
  const other=twins.get(format);
  return other?[other]:[];
}

export function newTextureView(cmd,id,v,formats){
  const parent=cmd.objects.get(u64(v,24)),flags=u32(v,44),format=formats.get(u32(v,40))?.[0];
  check(v.byteLength===72&&parent?.kind==='texture'&&flags<=3&&
    (!(flags&2)||flags===3&&u32(v,68)===0x05040302),'texture view descriptor');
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
    glass:type===2&&[70,71,80,81,90,115,186,204].includes(u32(v,40)),baseMip:parent.baseMip+start,mips,
    width:extent(parent.width),height:extent(parent.height),depth:extent(parent.depth)});
}

export function gpuView(t,mip=0,count=t.mips,slice=0){
  const options={format:t.format,baseMipLevel:(t.baseMip??0)+mip,mipLevelCount:count};
  if(!t.volume){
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

// A8 is byte-compatible with R8 during a blit. A Metal shader, however,
// sees the value in alpha. Expand after any earlier writes in this command
// encoder. Keep the converted view only until the end of this render pass.
export function sampledView(render,t){
  if(!t.alphaOnly)return gpuView(t);
  const views=render.alphaViews??=new Map();
  if(views.has(t))return views.get(t);
  const {cmd,encoder}=render,{gpu}=cmd;
  check(t.mips===1&&t.samples===1&&t.slices===1,'alpha view');
  // All earlier passes in the command buffer have finished sampling when
  // this expansion executes. Distinct masks in one pass must stay distinct.
  const pool=render.scratch.alphaTextures??=new Map();
  const counts=render.alphaCounts??=new Map();
  const extent=t.width+'x'+t.height;
  const index=counts.get(extent)??0;
  counts.set(extent,index+1);
  const key=extent+'/'+index;
  let dst=pool.get(key);
  if(!dst){
    render.reserve(t.width*t.height*4);
    dst=gpu.createTexture({size:[t.width,t.height],format:'rgba8unorm',
      usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
    render.scratch.push(dst);
    pool.set(key,dst);
  }
  const result=dst.createView();
  if(!cmd.alphaExpand){
    const module=gpu.createShaderModule({code:`
@group(0) @binding(0) var src:texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) n:u32)->@builtin(position) vec4f {
  let p=array<vec2f,3>(vec2f(-1,-1),vec2f(-1,3),vec2f(3,-1));
  return vec4f(p[n],0,1);
}
@fragment fn fs(@builtin(position) p:vec4f)->@location(0) vec4f {
  return vec4f(0,0,0,textureLoad(src,vec2i(p.xy),0).r);
}`});
    cmd.alphaExpand=gpu.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},
      fragment:{module,entryPoint:'fs',targets:[{format:'rgba8unorm'}]}});
  }
  const pipe=cmd.alphaExpand;
  const bind=gpu.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[{binding:0,resource:gpuView(t)}]});
  const pass=encoder.beginRenderPass({colorAttachments:[{view:result,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});
  pass.setPipeline(pipe);pass.setBindGroup(0,bind);pass.draw(3);pass.end();
  views.set(t,result);return result;
}
