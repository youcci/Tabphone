from pathlib import Path
p=Path('app/metal-pipeline.mjs')
s=p.read_text().replace("    check(vs===vertex&&profile>=0,'unsupported '+label);","""    if(vs!==vertex||profile<0){
      cmd.log('Pipeline descriptor '+[68,76,84,92,96,100,104,108,112,128,132].map(i=>u32(v,i)).join('/'));
      throw Error('unsupported '+label);
    }""").replace('check(type===2&&depth===1', 'check((type===2||(type===0&&height===1&&mips===1))&&depth===1')
s=s.replace('format,bpp,linear,mips,glass:glassFormats.has(fmt)', 'format,bpp,linear,mips,glass:type===2&&glassFormats.has(fmt)')
p.write_text(s)
p=Path('app/metal-commands.mjs')
s=p.read_text().replace("this.log('WebGPU completed '+ops.length+' Metal ops, '+dirty.size+' shared writes');","this.log('WebGPU completed '+ops.length+' Metal ops, '+dirty.size+' shared write'+(dirty.size===1?'':'s'));")
p.write_text(s)
p=Path('app/check-guest-metal.mjs')
s=p.read_text().replace("'WebGPU completed 24 Metal ops, 1 shared writes',\n      'WebGPU completed 24 Metal ops, 2 shared writes',","'glass_background_minimal_lpf',\n      'glass_background_r_lpf','glass_background_c_lpf','glass_background_cr_lpf',")
s=s.replace("    if(system){","""    assert.equal((log.match(/Metal: IOSurface [a-f0-9]{8}/g)||[]).length,4);
    assert.ok((log.match(/WebGPU completed \\d+ Metal ops/g)||[]).length>=6);
    if(system){""").replace('/GPU|Metal|backboardd|panel link|error|failed/i','/GPU|Metal|backboardd|panel link/i')
p.write_text(s)
p=Path('virtual-metal/probe.m')
s=p.read_text().replace('if(pixels[0]||center!=left||((center>>8)&255)<160||!(center>>24))return 18;', '''int green=(center>>8)&255;
        if(pixels[0]||center!=left||green<213+3*trial||green>215+3*trial||!(center>>24))return 18;''')
p.write_text(s)
