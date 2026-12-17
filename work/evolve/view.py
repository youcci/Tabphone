from pathlib import Path
p=Path('app/metal-pipeline.mjs')
s="import {compatibleViews,newTextureView} from './metal-view.mjs';\n"+p.read_text()
s=s.replace("  const base=op===521?64:56;", """  if(op===535)return newTextureView(cmd,id,v,formats);
  const base=op===521||op===539?64:56;""").replace("    if(op===521)cmd.log", """    if(op===539)check(!u64(v,56)||u64(v,56)>=pitch*height,'linear texture pitch');
    if(op===521)cmd.log""").replace('    sampleCount:samples,dimension,format,usage});','    sampleCount:samples,dimension,format,usage,viewFormats:compatibleViews(format)});').replace("  cmd.objects.set(id,{kind:'texture',size,handle,", "  cmd.objects.set(id,{kind:'texture',size,type,baseMip:0,allocation:{refs:1,format},handle,")
p.write_text(s)
p=Path('app/metal-commands.mjs')
s=p.read_text().replace('    object.handle?.destroy();', '''    this.objects.delete(id);
    if(object.allocation&&--object.allocation.refs)return;
    object.handle?.destroy();''').replace('    this.allocated-=object.size;\n    this.objects.delete(id);','    this.allocated-=object.size;').replace("    if(op>=519&&op<=521)", "    if(op>=519&&op<=521||op===535||op===539)")
p.write_text(s)
for file in ['render','state','compute','mips','siri']:
 p=Path('app/metal-'+file+'.mjs')
 s="import {gpuView} from './metal-view.mjs';\n"+p.read_text()
 for t in ['t','source','target','resolve','distance','src','dst','output']:
  s=s.replace(t+'.handle.createView({mipLevelCount:1})','gpuView('+t+',0,1)').replace(t+'.handle.createView()','gpuView('+t+')')
 s=s.replace('t.handle.createView({baseMipLevel,mipLevelCount:1})','gpuView(t,baseMipLevel,1)').replace('mipLevel:mip},','mipLevel:(t.baseMip??0)+mip},').replace('copyTextureToTexture({texture:handle},','copyTextureToTexture({texture:handle,mipLevel:this.target.baseMip||0},')
 s=s.replace('    const format=intermediates.get(dst.format);',"""    const format=intermediates.get(dst.format)||
      (dst.format==='rgba8unorm'&&dst.allocation?.format==='rgba8unorm-srgb'?'rgba8unorm':null);""")
 p.write_text(s)
