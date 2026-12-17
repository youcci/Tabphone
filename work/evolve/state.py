from pathlib import Path
p=Path("app/metal-commands.mjs")
s="import {depthState} from './metal-state.mjs';\n"+p.read_text()
a=s.index('    if(op===523)')
b=s.index('    if(op===526)',a)
s=s[:a]+"    if(op===523){this.objects.set(id,depthState(v));return;}\n"+s[b:]
p.write_text(s)
p=Path('app/metal-pipeline.mjs')
s=p.read_text()
s=s.replace("""    check(format&&u32(v,96)===1&&slots>=1&&slots<=8&&!u32(v,104)&&!u32(v,108)
      &&u32(v,112)===4,""","""    const samples=u32(v,96),depth=u32(v,104),stencil=u32(v,108),flags=u32(v,112);
    const depthFormat=depth||stencil?formats.get(depth||stencil)?.[0]:null;
    check((!depth||depthFormat?.startsWith('depth'))&&(!stencil||depthFormat?.endsWith('stencil8'))&&
      (!depth||!stencil||depth===stencil),'pipeline depth-stencil format');
    check(format&&(samples===1||samples===4)&&(!luma||samples===1)&&slots>=1&&slots<=8
      &&(flags===4||flags===5&&samples===4),""")
s=s.replace("    let ready,error;", "    let ready,error,descriptor;")
s=s.replace("""      ready=gpu.createRenderPipelineAsync({layout:'auto',vertex:{module,entryPoint:'vs',buffers},
        fragment:{module,entryPoint:'fs',targets:[color]}});""","""      descriptor={layout:'auto',vertex:{module,entryPoint:'vs',buffers},
        fragment:{module,entryPoint:'fs',targets:[color]},primitive:{frontFace:'cw'},
        multisample:{count:samples,alphaToCoverageEnabled:!!(flags&1)}};
      if(depthFormat)descriptor.depthStencil={format:depthFormat,depthWriteEnabled:false,depthCompare:'always'};
      ready=gpu.createRenderPipelineAsync(descriptor);""")
s=s.replace("pipeline:handle,bindings,buffers,format,fixed,textured,luma", "pipeline:handle,bindings,buffers,format,fixed,textured,luma,\n      descriptor,depthFormat,samples,variants:new Map()")
p.write_text(s)
