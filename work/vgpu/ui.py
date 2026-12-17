from pathlib import Path
p=Path('app/index.html')
s=p.read_text().replace('The app checks returned pixels from a QuartzCore glass shader.', 'The app checks pixels from four QuartzCore glass shaders, shared events and a locked IOSurface. Results appear in the console.').replace('Unsupported pipelines may stop startup.', 'On the tested iOS build a required compositor pipeline fails and startup stops. Leave this off for normal use.')
p.write_text(s)
p=Path('app/ui.js')
s=p.read_text().replace('Experimental device. Unsupported Metal pipelines can stop startup. Checkpoint saving is disabled.', 'Diagnostic boot only. The tested compositor stops at an unsupported pipeline. Saving is disabled.').replace('iOS verified buffer copies, shared events and QuartzCore glass on an IOSurface.', 'iOS verified buffer copies, shared events and four QuartzCore glass shaders on an IOSurface.')
s=s.replace("  $('cores-label').hidden=", "  $('metal').title=navigator.gpu?'Check the virtual device in a disposable guest':'Hardware WebGPU is required';\n  $('cores-label').hidden=")
s=s.replace("    $('cores').value=String(d.cpus);","    if(mode==='boot')$('cores').value=String(d.cpus);")
p.write_text(s)
p=Path('app/metal-pipeline.mjs')
s=p.read_text().replace("cmd.log('Pipeline descriptor '+[68,76,84,92,96,100,104,108,112,128,132].map(i=>u32(v,i)).join('/'));", """cmd.log('Requested '+u32(v,68)+' vertex constants, '+u32(v,76)+' fragment constants, '+
        u32(v,92)+' attributes, '+u32(v,100)+' color slots');""")
p.write_text(s)
