from pathlib import Path
p=Path('app/metal-commands.mjs')
s=p.read_text().replace('    const get=(id,offset,n,write=false)=>{','    const get=(id,offset,n,write=false,texels=false)=>{').replace("""      check(b?.kind==='buffer'&&n>0&&offset+n<=b.size&&!(offset%4||n%4),'buffer range');
      if(b.at){
        const spans=write?dirty:buffers;
        if(!spans.has(b))spans.set(b,[]);
        spans.get(b).push([offset,offset+n]);
      }""", """      check(b?.kind==='buffer'&&n>0&&offset+n<=b.size&&(texels||!(offset%4||n%4)),'buffer range');
      if(b.at){
        // Queue transfers must be whole words. Keep the extra bytes on
        // the GPU side only, even when a heap buffer is just one byte.
        const first=offset-offset%4,last=Math.min(b.size,Math.ceil((offset+n)/4)*4);
        const record=spans=>{
          if(!spans.has(b))spans.set(b,[]);
          spans.get(b).push([first,last]);
        };
        if(!write||first!==offset||last!==offset+n)record(buffers);
        if(write)record(dirty);
      }""").replace('get(id,offset,span);','get(id,offset,span,false,true);').replace('get(id,offset,span,write);','get(id,offset,span,write,true);')
s=s.replace('        gpu.queue.writeBuffer(b.handle,start,await this.memory.read(b.at+start,end-start));', '''        const data=await this.memory.read(b.at+start,end-start);
        if(data.length%4){
          const padded=new Uint8Array(Math.ceil(data.length/4)*4);
          padded.set(data);gpu.queue.writeBuffer(b.handle,start,padded);
        }else gpu.queue.writeBuffer(b.handle,start,data);''').replace('        const size=end-start;', '        const size=Math.ceil((end-start)/4)*4;').replace('readbacks.push([b.at+start,to]);','readbacks.push([b.at+start,to,end-start]);').replace('for(const [address,to] of readbacks)','for(const [address,to,n] of readbacks)').replace('this.memory.write(address,new Uint8Array(to.getMappedRange()));','this.memory.write(address,new Uint8Array(to.getMappedRange(),0,n));')
p.write_text(s)
p=Path('app/metal-render.mjs')
s=p.read_text().replace('''  const first=offset-offset%4,length=Math.ceil((offset+span)/4)*4-first;
  if(!upload&&length>w*h*d*texture.bpp)get(bufferId,first,length);
  const buffer=get(bufferId,first,length,!upload);''','''  if(!upload&&span>w*h*d*texture.bpp)get(bufferId,offset,span,false,true);
  const buffer=get(bufferId,offset,span,!upload,true);''')
p.write_text(s)
p=Path('app/metal-tests.mjs')
p.write_text(p.read_text().replace('[[2,4,128,false]]','[[2,4,128,false,true]]'))
p=Path('virtual-metal/probe.m')
s=p.read_text().replace('    if(!scratch||!cube||!mipmap||!last||!environment||!layers)', '''    id<MTLBuffer> one=[device newBufferWithLength:1 options:MTLResourceStorageModeShared];
    id<MTLBuffer> small=[device newBufferWithLength:1 options:MTLResourceStorageModeShared];
    if(!one||!small)return 43;
    *(unsigned char*)one.contents=0xab;
    *(unsigned char*)small.contents=0;
    if(!scratch||!cube||!mipmap||!last||!environment||!layers)''').replace('    for(unsigned face=0;face<6;face++)\n      [blit copyFromBuffer:src', '''    [blit copyFromBuffer:one sourceOffset:0 sourceBytesPerRow:1 sourceBytesPerImage:1
      sourceSize:MTLSizeMake(1,1,1) toTexture:last destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0,0,0)];
    [blit copyFromTexture:last sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,0)
      sourceSize:MTLSizeMake(1,1,1) toBuffer:small destinationOffset:0 destinationBytesPerRow:1 destinationBytesPerImage:1];
    for(unsigned face=0;face<6;face++)
      [blit copyFromBuffer:src''').replace('    if(memcmp(src.contents,', '''    if(*(unsigned char*)small.contents!=0xab)return 44;
    puts("Metal: one-byte buffers verified");
    if(memcmp(src.contents,''')
p.write_text(s)
for file in ['app/check-guest-metal.mjs','evolve/observe.mjs']:
 p=Path(file)
 p.write_text(p.read_text().replace("'Metal: cube and array slices verified',","'Metal: one-byte buffers verified','Metal: cube and array slices verified',"))
