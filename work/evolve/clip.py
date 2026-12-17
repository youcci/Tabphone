from pathlib import Path
p=Path('app/guest-metal.mjs')
s=p.read_text().replace("['depth32float-stencil8'].filter","['depth32float-stencil8','depth-clip-control'].filter")
p.write_text(s)
p=Path('app/metal-render.mjs')
s=p.read_text().replace("      case 4127:case 4128:", """      case 4125:
        check(v.byteLength===8&&q(0)<=1,'depth clip mode');
        check(!q(0)||this.cmd.gpu.features.has('depth-clip-control'),'depth clamp unavailable');
        this.unclippedDepth=!!q(0);break;
      case 4127:case 4128:""")
p.write_text(s)
p=Path('app/metal-state.mjs')
s=p.read_text().replace("if(!depth&&frontFace", "if(!render.unclippedDepth&&!depth&&frontFace").replace('  if(index&&(primitive===2', '''  if(render.unclippedDepth)desc.primitive.unclippedDepth=true;
  if(index&&(primitive===2''')
p.write_text(s)
p=Path('virtual-metal/probe.m')
s=p.read_text().replace('      [draw setDepthStencilState:trial?state:less];','''      [draw setDepthClipMode:MTLDepthClipModeClip];
      [draw setDepthStencilState:trial?state:less];''')
p.write_text(s)
p=Path('app/check-maps.mjs')
s=p.read_text().replace("const adapter=await navigator.gpu.requestAdapter(),gpu=await adapter.requestDevice();", """const adapter=await navigator.gpu.requestAdapter();
    const clamp=adapter.features.has('depth-clip-control');
    const gpu=await adapter.requestDevice({requiredFeatures:clamp?['depth-clip-control']:[]});""")
s=s.replace("    for(const [name,base,constant] of [['Clear','clear'],['Grid','grid',0],['Grid','grid',1],['ImageCopy','imageCopy']]){", """    const cases=[['Clear','clear'],['Grid','grid',0],['Grid','grid',1],['ImageCopy','imageCopy'],['Clear','clear','Clip']];
    if(clamp)cases.push(['Clear','clear','Clamp']);
    for(const [name,base,constant] of cases){""")
s=s.replace('data.set([1,0,1,1,0.5],64);', "data.set([1,0,1,1,clear&&constant?1.5:0.5],64);")
s=s.replace('        render.pipeline=pipe;', """        render.pipeline=pipe;
        render.op(4125,new DataView(new BigUint64Array([constant==='Clamp'?1n:0n]).buffer));""")
s=s.replace('        if(pixel!==(image?', """        const clipped=constant==='Clip';
        if(pixel!==(clipped?0:image?""").replace('visible!==1||upper','visible!==(clipped?0:1)||upper')
s=s.replace("  assert.equal(Object.values(results).filter(v=>v==='ok').length,4);","""  assert.ok(results.ClearClip&&results.Grid0&&results.Grid1&&results.Clear&&results.ImageCopy);
  assert.ok(Object.values(results).every(v=>v==='ok'));""")
p.write_text(s)
