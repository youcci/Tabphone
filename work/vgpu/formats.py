from pathlib import Path
p=Path('app/metal-pipeline.mjs')
s=p.read_text()
s=s.replace("const formats=new Map([[70,'rgba8unorm'],[80,'bgra8unorm'],[115,'rgba16float']]);", """// MTLPixelFormat raw values and byte widths. Only the four-channel
// normalized / float targets below are supported by the glass shader ABI.
const formats=new Map([
  [10,['r8unorm',1]],[13,['r8uint',1]],[14,['r8sint',1]],
  [23,['r16uint',2]],[24,['r16sint',2]],[25,['r16float',2]],
  [30,['rg8unorm',2]],[33,['rg8uint',2]],[34,['rg8sint',2]],
  [53,['r32uint',4]],[54,['r32sint',4]],[55,['r32float',4]],
  [63,['rg16uint',4]],[64,['rg16sint',4]],[65,['rg16float',4]],
  [70,['rgba8unorm',4]],[71,['rgba8unorm-srgb',4]],[80,['bgra8unorm',4]],
  [81,['bgra8unorm-srgb',4]],[90,['rgb10a2unorm',4]],[105,['rg32float',8]],
  [115,['rgba16float',8]],[125,['rgba32float',16]]
]);
const glassFormats=new Set([70,71,80,81,90,115]);""")
s=s.replace("check(vs===vertex&&profile>=0,'unrecognized pipeline');\n    const format=formats.get(u32(v,128));", """const label=(vs+' + '+fs).replace(/[^a-zA-Z0-9._ +]/g,'?').slice(0,84);
    check(vs===vertex&&profile>=0,'unsupported '+label);
    const target=u32(v,128);
    const format=glassFormats.has(target)&&formats.get(target)[0];""")
s=s.replace("const fmt=u32(v,base),format=formats.get(fmt),width=", "const fmt=u32(v,base),[format,bpp]=formats.get(fmt)??[],width=")
s=s.replace("  const bpp=fmt===115?8:4,size=width*height*bpp;\n  check(format&&width&&height&&width<=4096&&height<=4096&&cmd.allocated+size<=64<<20,'texture size or format '+fmt);\n  check(u32(v,base+4)===2&&[16,20,24,28].every(p=>u32(v,base+p)===1),'texture shape');","""  check(format&&width&&height&&width<=4096&&height<=4096,'texture size or format '+fmt);
  const type=u32(v,base+4),depth=u32(v,base+16),mips=u32(v,base+20);
  const layers=u32(v,base+24),samples=u32(v,base+28);
  check(type===2&&depth===1&&layers===1&&samples===1&&mips>0&&
    mips<=1+Math.floor(Math.log2(Math.max(width,height))),
    'texture type '+type+' depth '+depth+' mips '+mips+' layers '+layers+' samples '+samples);
  let size=0;
  for(let mip=0;mip<mips;mip++)size+=Math.max(1,width>>mip)*Math.max(1,height>>mip)*bpp;
  check(cmd.allocated+size<=64<<20,'texture memory limit');""")
s=s.replace("check(b?.kind==='buffer'&&offset%bpp===0", "check(mips===1&&b?.kind==='buffer'&&offset%Math.max(4,bpp)===0")
s=s.replace("size:[width,height],format,usage","size:[width,height],mipLevelCount:mips,format,usage").replace("format,bpp,linear});","format,bpp,linear,mips,glass:glassFormats.has(fmt)});")
p.write_text(s)
p=Path('app/metal-render.mjs')
s=p.read_text().replace('view:target.handle.createView()','view:target.handle.createView({mipLevelCount:1})')
s=s.replace("distance!==this.target&&source!==this.target","source.glass&&distance.glass&&distance!==this.target&&source!==this.target")
p.write_text(s)
p=Path('app/guest-metal.mjs')
s=p.read_text().replace('if(op!==code||size!==n)','if(op!==code||size!==n||slot!==this.slot)').replace('unused by swap here. The first','with swap starting at 16 MiB. The first')
p.write_text(s)
p=Path('app/virtual-metal.mjs')
s=p.read_text().replace('this.record=record.slice();','this.record=Uint8Array.from(record);').replace('if(!size||!align||','if(!size||!align||align>region||').replace('if(input.length!==6||','if(nout!==1||input.length!==6||(b<d+256+f&&d<b+256+e)||').replace('if(!this.blocks.delete(a))','if(nout||!this.blocks.delete(a))')
s=s.replace('      if(remain<16){at+=remain;continue;}',"""      if(remain<16){
        if(remain>end-at)throw Error('short submit padding');
        at+=remain;continue;
      }""")
p.write_text(s)
