from pathlib import Path
p=Path('app/metal-render.mjs')
s=p.read_text()
a=s.index('export function transferTexture')
b=s.index('export class Render')
s=s[:a]+'''function subresource(t,mip,x=0,y=0){
  check(t?.kind==='texture'&&mip<t.mips,'invalid texture level');
  return {image:{texture:t.handle,origin:[x,y,0],mipLevel:mip},
    width:Math.max(1,t.width>>mip)-x,height:Math.max(1,t.height>>mip)-y};
}

export function transferTexture(op,v,objects,get,encoder,sync){
  const q=i=>u64(v,i*8),upload=op<=12290;
  check((op%2===1&&v.byteLength===104)||(op%2===0&&v.byteLength===112&&!q(13)),'image transfer descriptor');
  const texture=objects.get(q(upload?1:0));
  const bufferId=q(upload?0:1),offset=q(upload?2:10),bytesPerRow=q(upload?3:11),bytesPerImage=q(upload?4:12);
  const [x,y,z]=upload?[q(10),q(11),q(12)]:[q(4),q(5),q(6)];
  const w=q(upload?5:7),h=q(upload?6:8);
  const {image,width,height}=subresource(texture,q(upload?9:3),x,y);
  check(w&&h&&w<=width&&h<=height&&!z&&!q(upload?8:2)&&q(upload?7:9)===1,'image region');
  check(bytesPerRow>=w*texture.bpp&&bytesPerRow%4===0&&
    (!bytesPerImage||bytesPerImage>=h*bytesPerRow),'image pitch');
  const buffer=get(bufferId,offset,(h-1)*bytesPerRow+w*texture.bpp,!upload);
  if(!upload||w!==texture.width||h!==texture.height)sync(texture,false);
  const rows=bytesPerRow%256?1:h;
  check(h/rows<=4096,'image rows');
  for(let i=0;i<h;i+=rows){
    const linear={buffer,offset:offset+i*bytesPerRow,bytesPerRow:rows>1?bytesPerRow:undefined};
    image.origin=[x,y+i,0];
    if(upload)encoder.copyBufferToTexture(linear,image,[w,rows]);
    else encoder.copyTextureToBuffer(image,linear,[w,rows]);
  }
  if(upload)sync(texture,true);
}

// Preserve Metal's region and mip-range copies entirely on the GPU.
export function copyTexture(op,v,objects,encoder,sync){
  const q=i=>u64(v,i*8),a=objects.get(q(0)),b=objects.get(q(1));
  check(a?.kind==='texture'&&b?.kind==='texture'&&a!==b&&a.format===b.format,'texture copy format');
  sync(a,false);
  const copy=(src,dst,w,h)=>{
    check(w&&h&&w<=src.width&&h<=src.height&&w<=dst.width&&h<=dst.height,'texture copy bounds');
    if(w!==b.width||h!==b.height)sync(b,false);
    encoder.copyTextureToTexture(src.image,dst.image,[w,h]);
  };
  if(op===12295){
    check(v.byteLength===64&&!q(2)&&!q(4)&&q(6)===1&&q(7)>0&&q(7)<=a.mips,'copy slices');
    for(let i=0;i<q(7);i++){
      const src=subresource(a,q(3)+i);
      copy(src,subresource(b,q(5)+i),src.width,src.height);
    }
  }else{
    check((op===12293?v.byteLength===120:v.byteLength===128&&!q(15))&&
      !q(2)&&!q(6)&&q(9)===1&&!q(10)&&!q(14),'copy region');
    copy(subresource(a,q(3),q(4),q(5)),subresource(b,q(11),q(12),q(13)),q(7),q(8));
  }
  sync(b,true);
}

'''+s[b:]
p.write_text(s)
p=Path('app/metal-commands.mjs')
s=p.read_text().replace('Render,transferTexture','Render,transferTexture,copyTexture')
s=s.replace('export class MetalCommands{','''// Merge overlapping accesses, leaving unrelated shared bytes untouched.
export function ranges(spans){
  const merged=[];
  for(const [offset,end] of spans.sort((a,b)=>a[0]-b[0])){
    const last=merged.at(-1);
    if(last&&offset<=last[1])last[1]=Math.max(last[1],end);
    else merged.push([offset,end]);
  }
  return merged;
}

export class MetalCommands{''')
s=s.replace('const buffers=new Set(),dirty=new Set()', 'const buffers=new Map(),dirty=new Map()')
s=s.replace('      buffers.add(b);\n      if(write&&b.at)dirty.add(b);','''      if(b.at){
        const spans=write?dirty:buffers;
        if(!spans.has(b))spans.set(b,[]);
        spans.get(b).push([offset,offset+n]);
      }''')
s=s.replace('          case 12289:case 12291:\n            transferTexture(op===12289,v,this.objects,get,encoder,sync);break;', '''          case 12289:case 12290:case 12291:case 12292:
            transferTexture(op,v,this.objects,get,encoder,sync);break;
          case 12293:case 12294:case 12295:
            copyTexture(op,v,this.objects,encoder,sync);break;''')
a=s.index('      for(const b of buffers)')
b=s.index('      gpu.queue.submit',a)
s=s[:a]+'''      for(const [b,reads] of buffers)for(const [start,end] of ranges(reads)){
        gpu.queue.writeBuffer(b.handle,start,await this.memory.read(b.at+start,end-start));
      }
      for(const [b,writes] of dirty)for(const [start,end] of ranges(writes)){
        const size=end-start;
        const to=gpu.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
        readbacks.push([b.at+start,to]);scratch.push(to);
        encoder.copyBufferToBuffer(b.handle,start,to,0,size);
      }
'''+s[b:]
s=s.replace('for(const [b,to] of readbacks)', 'for(const [address,to] of readbacks)').replace('this.memory.write(b.at,new Uint8Array(to.getMappedRange(),0,b.size))','this.memory.write(address,new Uint8Array(to.getMappedRange()))')
p.write_text(s)
p=Path('virtual-metal/probe.m')
s=p.read_text().replace('    id<MTLTexture> output=[device newTextureWithDescriptor:desc];','''    id<MTLTexture> output=[device newTextureWithDescriptor:desc];
    id<MTLTexture> staging=[device newTextureWithDescriptor:desc];
    if(!staging)return 21;''')
s=s.replace('      [blit copyFromTexture:output sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,0)\n        sourceSize:MTLSizeMake(W,H,1) toBuffer:', '''      if(!trial){
        [blit copyFromTexture:output sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,0)
          sourceSize:MTLSizeMake(W,H,1) toTexture:staging destinationSlice:0 destinationLevel:0
          destinationOrigin:MTLOriginMake(0,0,0)];
      }
      [blit copyFromTexture:trial?output:staging sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,0)
        sourceSize:MTLSizeMake(W,H,1) toBuffer:''')
p.write_text(s)
