from pathlib import Path
p=Path('app/metal-commands.mjs')
s=p.read_text().replace('    const encoder=gpu.createCommandEncoder', '''    const budget=count=>{
      transfers+=count;
      check(transfers<=16384,'linear transfer limit');
    };
    const encoder=gpu.createCommandEncoder''').replace('      const buffer=get(id,offset,pitch*(t.height-1)+row,write);', '''      const span=pitch*(t.height-1)+row;
      // The IOSurface row padding belongs to the guest, too.
      if(write&&pitch>row&&t.height>1)get(id,offset,span);
      const buffer=get(id,offset,span,write);''').replace("      transfers+=t.height/rows;\n      check(transfers<=16384,'linear transfer limit');", "      budget(t.height/rows);").replace('this.objects,get,encoder,sync);','this.objects,get,encoder,sync,budget);')
s=s.replace('    const v=view(bytes),op=u32(v,0),id=u64(v,16);','''    const v=view(bytes),op=u32(v,0),id=u64(v,16);
    check(bytes.length>=24&&bytes.length%8===0,'control length');''')
p.write_text(s)
p=Path('app/metal-render.mjs')
s=p.read_text().replace('function transferTexture(op,v,objects,get,encoder,sync){','function transferTexture(op,v,objects,get,encoder,sync,budget){').replace('  const buffer=get(bufferId,offset,(h-1)*bytesPerRow+w*texture.bpp,!upload);', '''  const span=(h-1)*bytesPerRow+w*texture.bpp;
  if(!upload&&h>1&&bytesPerRow>w*texture.bpp)get(bufferId,offset,span);
  const buffer=get(bufferId,offset,span,!upload);''').replace("  check(h/rows<=4096,'image rows');","  budget(h/rows);")
p.write_text(s)
p=Path('app/metal-tests.mjs')
s=p.read_text().replace('import {MetalCommands}', 'import {MetalCommands,ranges}').replace("  assert.throws(()=>link.access(0,header,true),/order/);","""  assert.throws(()=>link.access(0,header,true),/order/);
  header.set(new Uint8Array(new Uint32Array([2,8,2]).buffer));
  assert.throws(()=>link.access(0,header,true),/order/);""")
s+="""
test('Metal readback ranges leave gaps in guest buffers intact',()=>{
  assert.deepEqual(ranges([[32,48],[8,16],[36,40],[16,20],[4,12]]),[[4,20],[32,48]]);
  assert.deepEqual(ranges([]),[]);
});
"""
p.write_text(s)
p=Path('app/worker.mjs')
s=p.read_text().replace("let virtualGPU=false,metalStarted=false;", "let virtualGPU=false,metalStarted=false,glassVerified=false;")
s=s.replace("  if(virtualGPU&&!metalStarted&&tail.includes('METAL-READY')){\n    if(!tail.includes('Metal: QuartzCore glass verified'))", """  if(virtualGPU&&!metalStarted&&tail.includes('Metal: QuartzCore glass verified'))glassVerified=true;
  if(virtualGPU&&!metalStarted&&tail.includes('METAL-READY')){
    if(!glassVerified)""")
p.write_text(s)
