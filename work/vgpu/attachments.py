from pathlib import Path
p=Path('app/metal-render.mjs')
s=p.read_text()
a=s.index('    check(v.byteLength===240')
b=s.index('    this.vertex=new Map()',a)
s=s[:a]+'''    const count=u32(v,0),flags=u32(v,4);
    check(count>0&&count<=8&&v.byteLength===152+88*count&&!(flags&~7)&&u32(v,8)<=1&&
      u32(v,20)<=1&&!u64(v,24)&&!u64(v,88),'render attachments '+count+' flags '+flags);
    const target=cmd.objects.get(u64(v,152));
    check(target?.kind==='texture','missing target');
    if(flags&2)check(u32(v,12)===target.width&&u32(v,16)===target.height,'pass size');
    // Only programs whose reflection exports color 0 are accepted. Other
    // declared slots can still have load/store actions, including clears.
    const seen=new Set();
    for(let i=0;i<count;i++){
      const p=152+88*i,id=u64(v,p);
      if(!id)continue;
      const t=cmd.objects.get(id),load=u32(v,p+48),store=u32(v,p+52);
      check(t?.kind==='texture'&&!seen.has(t)&&!u64(v,p+8)&&load<=2&&store<=1&&
        [56,60,64,68].every(j=>!u32(v,p+j)),'attachment state '+i);
      seen.add(t);
      const clearValue=load===2?[16,24,32,40].map(j=>v.getFloat64(p+j,true)):[0,0,0,0];
      check(clearValue.every(Number.isFinite),'clear color');
      const color={view:t.handle.createView({mipLevelCount:1}),loadOp:load===1?'load':'clear',
        storeOp:store?'store':'discard',clearValue};
      if(load===1)sync(t,false);
      if(!i)this.color=color;
      else if(load!==1&&store){
        encoder.beginRenderPass({colorAttachments:[color]}).end();
        sync(t,true);
      }
    }
'''+s[b:]
s=s.replace('    if(load===1)sync(target,false);\n','')
p.write_text(s)
p=Path('app/metal-commands.mjs')
s=p.read_text().replace('    this.allocated=0;','''    this.allocated=0;
    this.capacity=192<<20;''')
s=s.replace("size<=16<<20&&this.allocated+size<=64<<20,'buffer limit'", "size<=32<<20&&this.allocated+size<=this.capacity,'buffer limit '+size")
s=s.replace("if(scope)await gpu.popErrorScope();","if(scope)await gpu.popErrorScope();")
p.write_text(s)
p=Path('app/metal-pipeline.mjs')
s=p.read_text().replace('cmd.allocated+size<=64<<20','cmd.allocated+size<=cmd.capacity').replace('cmd.allocated+total<=64<<20','cmd.allocated+total<=cmd.capacity')
p.write_text(s)
p=Path('app/virtual-metal.mjs')
s=p.read_text().replace("if(n>16<<20)throw Error('oversize read')","if(n>32<<20)throw Error('oversize read')")
p.write_text(s)
p=Path('app/ui.js')
s=p.read_text().replace("        checkpoint&&d.w===640", "        useGPU()?'Experimental Metal display connected. Unsupported commands can leave the screen blank.':\n        checkpoint&&d.w===640")
p.write_text(s)
