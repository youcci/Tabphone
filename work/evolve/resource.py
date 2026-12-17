from pathlib import Path
p=Path("app/metal-commands.mjs")
s=p.read_text()
s=s.replace("  remove(id){", """  // WebGPU doesn't expose explicit device heaps. Back each live,
  // non-overlapping allocation separately and charge the actual storage
  // once. Hold the placement until the resource's destroy message.
  place(heapId,offset,length){
    const heap=this.objects.get(heapId);
    check(heap?.kind==='heap'&&length>0&&offset+length<=heap.length,'heap range');
    for(const entry of heap.placements)
      check(offset>=entry.end||offset+length<=entry.offset,'overlapping heap placement');
    return {heap,offset,end:offset+length};
  }
  remove(id){""")
s=s.replace("    if(object){this.memory.listeners?.delete(id);object.handle?.destroy();this.allocated-=object.size;this.objects.delete(id);}","""    if(!object)return;
    this.memory.listeners?.delete(id);
    object.handle?.destroy();
    object.placement?.heap.placements.delete(object.placement);
    this.allocated-=object.size;
    this.objects.delete(id);""")
s=s.replace("""    if(op===515){
      const at=u64(v,32),length=u64(v,40);
      this.memory.validate(at,length);
      this.objects.set(id,{kind:'heap',size:0,at,length});return;
    }""","""    if(op===514||op===515){
      const shared=op===515;
      const at=shared?u64(v,32):0,length=u64(v,shared?40:32);
      const type=u32(v,shared?52:44);
      check(v.byteLength===(shared?56:48)&&type<=1&&length>0&&length<=2**32,'heap descriptor');
      if(shared)this.memory.validate(at,length);
      this.objects.set(id,{kind:'heap',size:0,at,length,shared,type,placements:new Set()});return;
    }""")
s=s.replace("""      if(op===518){
        const heap=this.objects.get(u64(v,24));
        check(heap?.kind==='heap'&&at+size<=heap.length,'heap range');
        at+=heap.at;
      }""","""      let placement;
      if(op===518){
        placement=this.place(u64(v,24),at,size);
        const {heap}=placement;
        at=heap.shared?heap.at+at:0;
      }""")
s=s.replace("      this.objects.set(id,{kind:'buffer',handle,at,size});","""      placement?.heap.placements.add(placement);
      this.objects.set(id,{kind:'buffer',handle,at,size,placement});""")
p.write_text(s)
p=Path("app/metal-pipeline.mjs")
s=p.read_text().replace("  [115,['rgba16float',8]],[125,['rgba32float',16]]", """  [115,['rgba16float',8]],[125,['rgba32float',16]],
  [250,['depth16unorm',2]],[252,['depth32float',4]],[253,['stencil8',1]],
  [255,['depth24plus-stencil8',4]],[260,['depth32float-stencil8',8]]""")
a=s.index('  check((type===2')
b=s.index('    const buffer=u64(v,32)',a)
s=s[:a]+"""  const volume=type===7,multi=type===4,aspect=fmt>=250;
  const dimension=volume?'3d':'2d';
  const limit=volume?cmd.gpu.limits.maxTextureDimension3D:4096;
  check((type===2||type===0&&height===1&&mips===1||volume||multi)&&layers===1&&
    samples===(multi?4:1)&&depth>0&&(volume||depth===1)&&Math.max(width,height,depth)<=limit&&
    mips>0&&mips<=1+Math.floor(Math.log2(Math.max(width,height,depth)))&&
    (!multi||mips===1)&&(!(multi||volume||aspect)||op===519)&&!(volume&&aspect),
    'texture type '+type+' depth '+depth+' mips '+mips+' layers '+layers+' samples '+samples);
  check(fmt!==260||cmd.gpu.features.has('depth32float-stencil8'),'depth-stencil format');
  check(!multi||glassFormats.has(fmt)||aspect||[10,25,30,65].includes(fmt),'multisampled format '+fmt);
  let size=0;
  for(let mip=0;mip<mips;mip++)size+=Math.max(1,width>>mip)*Math.max(1,height>>mip)*
    Math.max(1,depth>>mip)*bpp*samples;
  check(cmd.allocated+size<=cmd.capacity,'texture memory limit');
  let linear,placement;
  if(op===519){
    const heap=u64(v,40);
    if(heap&&(u32(v,base+36)&240)!==48){
      placement=cmd.place(heap,u64(v,48),size);
      check(!placement.heap.shared,'shared heap texture');
    }
  }else{
"""+s[b:]
a=s.index('  const usage=GPUTextureUsage.COPY_SRC')
b=s.index('  cmd.allocated+=size;',a)
s=s[:a]+"""  const usage=(multi?0:GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST)|
    (fmt===43?0:GPUTextureUsage.TEXTURE_BINDING)|
    (fmt===43||volume?0:GPUTextureUsage.RENDER_ATTACHMENT)|
    (!multi&&storageFormats.has(format)?GPUTextureUsage.STORAGE_BINDING:0);
  const handle=cmd.gpu.createTexture({size:[width,height,depth],mipLevelCount:mips,
    sampleCount:samples,dimension,format,usage});
  placement?.heap.placements.add(placement);
  cmd.objects.set(id,{kind:'texture',size,handle,width,height,depth,format,bpp,linear,mips,
    packed:fmt===43,placement,aspect,samples,volume,glass:type===2&&glassFormats.has(fmt)});
"""+s[b:]
p.write_text(s)
p=Path("app/guest-metal.mjs")
s=p.read_text().replace('const gpu=await adapter.requestDevice();',"""const requiredFeatures=['depth32float-stencil8'].filter(name=>adapter.features.has(name));
  const gpu=await adapter.requestDevice({requiredFeatures});""")
p.write_text(s)
p=Path("app/metal-compute.mjs")
s=p.read_text().replace("check(dst?.kind==='texture'&&storageFormats", "check(dst?.kind==='texture'&&!dst.volume&&dst.samples===1&&storageFormats").replace("src?.kind==='texture'&&src!==dst", "src?.kind==='texture'&&!src.volume&&src.samples===1&&src!==dst")
p.write_text(s)
p=Path("app/check-mps.mjs")
p.write_text(p.read_text().replace("kind:'texture',mips:1,format","kind:'texture',mips:1,samples:1,format"))
