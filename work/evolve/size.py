from pathlib import Path
p=Path("app/metal-pipeline.mjs")
s=p.read_text().replace('export function texture(cmd,id,v,op){\n  const base=op===521?64:56;', '''function textureLayout(cmd,v,base,op){
  check(v.byteLength>=base+48,'short texture descriptor');''').replace("  check(cmd.allocated+size<=cmd.capacity,'texture memory limit');","""  return {fmt,format,bpp,width,height,type,depth,mips,samples,volume,multi,aspect,dimension,size};
}

// Device-local texture placements are logical ranges. The guest allocator
// and texture creation must agree on every mip, depth slice and sample.
export function heapTextureSize(cmd,v,seq){
  check(v.byteLength===72,'heap query length');
  const {size}=textureLayout(cmd,v,24,519);
  const bytes=event(1027,seq,40),out=view(bytes);
  const align=256;
  out.setBigUint64(24,BigInt(Math.ceil(size/align)*align),true);
  out.setBigUint64(32,BigInt(align),true);
  return bytes;
}

export function texture(cmd,id,v,op){
  const base=op===521?64:56;
  const {fmt,format,bpp,width,height,type,depth,mips,samples,volume,multi,aspect,dimension,size}=textureLayout(cmd,v,base,op);
  check(cmd.allocated+size<=cmd.capacity,'texture memory limit');""")
p.write_text(s)
p=Path("app/metal-commands.mjs")
s=p.read_text().replace('uploadLibrary,texture,pipeline,sampler','uploadLibrary,texture,pipeline,sampler,heapTextureSize').replace('    if(op===513)', '    if(op===536)return heapTextureSize(this,v,seq);\n    if(op===513)')
p.write_text(s)
