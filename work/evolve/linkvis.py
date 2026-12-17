from pathlib import Path
p=Path('app/metal-render.mjs')
s="""import {visibilityBuffer,visibilityMode,visibilityQueries} from './metal-visibility.mjs';
"""+p.read_text()
s=s.replace('check(count<=8&&v.byteLength===152+88*count&&!(flags&~7)', '''const base=152+88*count;
    check(count<=8&&v.byteLength===base+(flags&16?16:0)&&!(flags&~23)''').replace("this.frontFace='cw'", """if(flags&16)this.visibility=visibilityBuffer(v,cmd.objects,base);
    this.frontFace='cw'""").replace('      case 4130:', '''      case 4132:
        this.visibilityOffset=visibilityMode(v,this.visibility);break;
      case 4130:''')
s=s.replace('this.draws.push({pipe,pipeline,','this.draws.push({pipe,pipeline,offset:this.visibilityOffset,')
s=s.replace('    const begin=attachment=>','    const queries=visibilityQueries(this);\n    const begin=attachment=>').replace('depthStencilAttachment:this.depth?.item','depthStencilAttachment:this.depth?.item,occlusionQuerySet:queries?.set')
s=s.replace('      pass.setPipeline(d.pipeline);','      if(d.offset!==undefined)queries.begin(pass);\n      pass.setPipeline(d.pipeline);')
s=s.replace('else pass.draw(3,1,d.start+i,d.firstInstance);','else pass.draw(3,1,d.start+i,d.firstInstance);\n          if(d.offset!==undefined)pass.endOcclusionQuery();')
s=s.replace('else pass.draw(d.count,d.instances,d.start,d.firstInstance);','else pass.draw(d.count,d.instances,d.start,d.firstInstance);\n        if(d.offset!==undefined)pass.endOcclusionQuery();')
s=s.replace('    if(this.color?.storeOp', '    queries?.resolve();\n    if(this.color?.storeOp')
p.write_text(s)
p=Path('virtual-metal/probe.m')
s=p.read_text().replace('        pass.colorAttachments[0].resolveTexture=output;', '''        *(uint64_t*)dst.contents=0;
        pass.visibilityResultBuffer=dst;
        pass.colorAttachments[0].resolveTexture=output;''').replace('      [draw setDepthStencilState:trial?state:less];','''      [draw setDepthStencilState:trial?state:less];
      if(!trial)[draw setVisibilityResultMode:MTLVisibilityResultModeBoolean offset:0];''').replace('      if(![peer waitUntilSignaledValue:trial+3', '''      if(!trial && *(uint64_t*)dst.contents!=1){puts("Metal: visibility mismatch");return 33;}
      if(![peer waitUntilSignaledValue:trial+3''')
p.write_text(s)
