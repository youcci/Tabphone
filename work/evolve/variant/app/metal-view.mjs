import {check,u32,u64} from './metal-wire.mjs';

// A Metal view has an independent object lifetime but shares every write
// with its parent. Keep one allocation, heap placement and byte charge until
// the last view disappears. Subranges are relative to the immediate parent.
const twins=new Map([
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
  check(format&&(parent.format===format||twins.get(parent.format)===format),'texture view format');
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
  cmd.objects.set(id,{...parent,type,format,slices,baseSlice:parent.baseSlice+slice,
    glass:type===2&&[70,71,80,81,90,115].includes(u32(v,40)),baseMip:parent.baseMip+start,mips,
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
    options.usage=GPUTextureUsage.TEXTURE_BINDING|(t.volume?0:GPUTextureUsage.RENDER_ATTACHMENT);
  }
  return t.handle.createView(options);
}
