from pathlib import Path
p=Path('app/metal-pipeline.mjs')
s=p.read_text().replace("  const dimension=volume?'3d':'2d';","""  const dimension=volume?'3d':'2d';
  const cube=type===5||type===6,array=type===3||type===6;
  const slices=cube?layers*6:layers;
  check((!cube||width===height)&&layers>0&&(array||layers===1)&&
    (slices===1||op===519&&!aspect&&slices<=cmd.gpu.limits.maxTextureArrayLayers),'texture slices');""").replace('||volume||multi)&&layers===1&&','||volume||multi||cube||array)&&').replace('Math.max(1,depth>>mip)*bpp*samples;','Math.max(1,depth>>mip)*bpp*samples*slices;').replace('volume,multi,aspect,dimension,size}', 'volume,multi,aspect,dimension,size,slices}').replace('createTexture({size:[width,height,depth]','createTexture({size:[width,height,volume?depth:slices]').replace('size,type,baseMip:0,allocation:', 'size,type,slices,baseSlice:0,baseMip:0,allocation:')
p.write_text(s)
p=Path('app/metal-view.mjs')
s=p.read_text().replace('  check(mips>0&&start+mips<=parent.mips&&(!flags||u32(v,48)===parent.type&&\n    u32(v,60)===0&&u32(v,64)===1),\'texture view range\');','''  const type=flags?u32(v,48):parent.type;
  const slice=flags?u32(v,60):0,slices=flags?u32(v,64):parent.slices;
  const compatible=type===parent.type||[2,3,5,6].includes(type)&&[2,3,5,6].includes(parent.type);
  check(mips>0&&start+mips<=parent.mips&&compatible&&slices>0&&slice+slices<=parent.slices&&
    (type===3||type===5&&slices===6||type===6&&slices%6===0||type!==5&&type!==6&&slices===1),
    'texture view range');''').replace('  parent.allocation.refs++;','''  if(type===5||type===6)check(extent(parent.width)===extent(parent.height),'cube view');
  parent.allocation.refs++;''').replace('...parent,format,baseMip:', '''...parent,type,format,slices,baseSlice:parent.baseSlice+slice,
    glass:type===2&&[70,71,80,81,90,115].includes(u32(v,40)),baseMip:''').replace('export function gpuView(t,mip=0,count=t.mips){','export function gpuView(t,mip=0,count=t.mips,slice=0){').replace('  if(t.allocation&&t.format', '''  if(!t.volume){
    check(slice<(t.slices??1),'texture slice range');
    options.dimension='2d';
    options.baseArrayLayer=(t.baseSlice??0)+slice;
    options.arrayLayerCount=1;
  }
  if(t.allocation&&t.format''')
p.write_text(s)
p=Path('app/metal-tests.mjs')
s=p.read_text().replace('mips:8,baseMip:0,type:2,','mips:8,baseMip:0,type:2,baseSlice:0,slices:1,').replace("{format:'r8unorm',baseMipLevel:7,mipLevelCount:1}", "{format:'r8unorm',baseMipLevel:7,mipLevelCount:1,dimension:'2d',baseArrayLayer:0,arrayLayerCount:1}")
p.write_text(s)
p=Path('app/metal-render.mjs')
s=p.read_text().replace('function subresource(t,mip,x=0,y=0,z=0){','function subresource(t,mip,x=0,y=0,z=0,slice=0){').replace("  return {image:{texture:t.handle,origin:[x,y,z],","""  check(slice<(t.slices??1),'texture slice');
  const layer=(t.baseSlice??0)+slice+z;
  return {image:{texture:t.handle,origin:[x,y,layer],""").replace('subresource(texture,q(upload?9:3),x,y,z);','subresource(texture,q(upload?9:3),x,y,z,q(upload?8:2));').replace("&&d<=depth&&!q(upload?8:2),'image region'", "&&d<=depth,'image region'").replace('  const rows=bytesPerRow%256?1:h;', '  const layer=image.origin[2];\n  const rows=bytesPerRow%256?1:h;').replace('image.origin=[x,y+i,z+k];','image.origin=[x,y+i,layer+k];')
s=s.replace("    check(v.byteLength===64&&!q(2)&&!q(4)&&q(6)===1&&q(7)>0&&q(7)<=a.mips,'copy slices');\n    for(let i=0;i<q(7);i++){\n      const src=subresource(a,q(3)+i);\n      copy(src,subresource(b,q(5)+i),src.width,src.height,src.depth);", """    check(v.byteLength===64&&q(6)>0&&q(7)>0&&q(2)+q(6)<=a.slices&&q(4)+q(6)<=b.slices&&
      q(3)+q(7)<=a.mips&&q(5)+q(7)<=b.mips,'copy slices');
    for(let layer=0;layer<q(6);layer++)for(let i=0;i<q(7);i++){
      const src=subresource(a,q(3)+i,0,0,0,q(2)+layer);
      copy(src,subresource(b,q(5)+i,0,0,0,q(4)+layer),src.width,src.height,src.depth);""").replace("&&!q(2)&&!q(10),'copy region'", ",'copy region'").replace('subresource(a,q(3),q(4),q(5),q(6)),subresource(b,q(11),q(12),q(13),q(14))','subresource(a,q(3),q(4),q(5),q(6),q(2)),subresource(b,q(11),q(12),q(13),q(14),q(10))')
s=s.replace("t.samples===1&&t!==this.target", "t.samples===1&&t.slices===1&&t!==this.target").replace('!source.volume&&source.samples===1','!source.volume&&source.slices===1&&source.samples===1')
s=s.replace("const color={view:gpuView(t,0,1)", "const color={view:gpuView(t,0,1,u32(v,p+64))").replace('[56,60,64,68,72,76,80]','[56,60,68,72,76,80]').replace('this.colors[i]={color,t,store,resolve};','this.colors[i]={color,t,store,resolve,slice:u32(v,p+64)};').replace('{texture:handle,mipLevel:this.target.baseMip||0}', '{texture:handle,mipLevel:this.target.baseMip||0,origin:[0,0,(this.target.baseSlice||0)+this.colors[0].slice]}')
p.write_text(s)
p=Path('app/metal-mips.mjs')
s=p.read_text().replace("(t.glass||['r8unorm'", "(t.glass||['rgba8unorm','rgba8unorm-srgb','bgra8unorm','bgra8unorm-srgb','rgba16float','r8unorm'").replace("budget(t.mips-1);","budget((t.mips-1)*t.slices);")
a=s.index('  const mip=');b=s.rindex('\n}')
s=s[:a]+'''  for(let layer=0;layer<t.slices;layer++){
'''+ '\n'.join('  '+x for x in s[a:b].replace('gpuView(t,baseMipLevel,1)','gpuView(t,baseMipLevel,1,layer)').splitlines())+'\n  }'+s[b:]
p.write_text(s)
for file in ['siri','compute']:
 p=Path('app/metal-'+file+'.mjs')
 s=p.read_text().replace("t.samples===1&&t.volume", "(t.slices??1)===1&&t.samples===1&&t.volume").replace("!dst.volume&&dst.samples", "!dst.volume&&(dst.slices??1)===1&&dst.samples").replace("!src.volume&&src.samples", "!src.volume&&(src.slices??1)===1&&src.samples")
 p.write_text(s)
p=Path('app/metal-commands.mjs')
s=p.read_text().replace("v.byteLength===24&&!q(1)&&q(2)<t.mips", "v.byteLength===24&&q(1)<t.slices&&q(2)<t.mips")
p.write_text(s)
