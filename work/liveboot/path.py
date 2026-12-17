from pathlib import Path
p=Path("metal-bridge/src/lib.rs")
s=p.read_text().replace('mod siri;','mod siri;\nmod path;').replace("        138..=140 if params", "        141..=142 if params.is_empty()=>path::NAMES[profile-141],\n        138..=140 if params").replace('    if (138..=140).contains(&profile) {','    if matches!(profile,141|142){return path::lower(&e,profile,f.bitcode);}\n    if (138..=140).contains(&profile) {')
p.write_text(s)
p=Path("metal-bridge/src/tile.rs")
s=p.read_text()
i=s.index('    let hash =')
j=s.index('    if (bytes.len(), hash)',i)
k=s.index('|| !matches!',j)
fn='pub(super) fn matches_air(bytes:&[u8],size:usize,tag:u64)->bool{\n'+s[i:j]+'    bytes.len()==size&&hash==tag\n}\n'
s=s[:i]+'''    let (size,tag)=[(7808,8163430426844758467),(7744,2179886834846570510),(8624,8200385672622277442)][n];
    if !matches_air(bytes,size,tag)
        '''+s[k:]
p.write_text(s+fn)
p=Path("app/metal-pipeline.mjs")
s=p.read_text().replace("    const material=materialProfile", """    const path=vs==='path_blit_vert_lph'&&fs==='attachment_clear_frag_lph';
    const material=materialProfile""").replace("if(!material&&!brim","if(!path&&!material&&!brim")
s=s.replace("    const target=u32(v,128);","""    const slot=path&&u32(v,200)?1:0;
    const target=u32(v,128+slot*40);""")
s=s.replace("    for(let i=1;i<slots;i++)check(!u32(v,160+40*i),'multiple color writes');","    for(let i=0;i<slots;i++)check(i===slot||!u32(v,160+40*i),'multiple color writes');")
s=s.replace("    const extraColor=vs.","    const extraColor=path||vs.")
s=s.replace("    const color=colorTarget(v,format);","""    if(path){
      bindings.splice(0,bindings.length,1);
      buffers.splice(0,buffers.length,{arrayStride:24,stepMode:'instance',attributes:[
        {shaderLocation:0,format:'float32x4',offset:0},{shaderLocation:1,format:'float16x4',offset:16}]});
    }
    const color=colorTarget(new DataView(v.buffer,v.byteOffset+40*slot,v.byteLength-40*slot),format);""")
s=s.replace('    if(maps||siri){', '    if(path){vertexProfile=141;fragmentProfile=142;}else if(maps||siri){')
s=s.replace('code:(material?', "code:(path?'':material?")
s=s.replace('bindings,buffers,format,analytic:', 'bindings,buffers,format,path,slot,analytic:')
p.write_text(s)
p=Path("app/metal-render.mjs")
s=p.read_text().replace("    check(this.color&&pipe&&pipe.format===this.target.format&&pipe.samples===this.target.samples,'target format');","""    const destination=this.colors[pipe?.slot||0]?.t;
    check(destination&&pipe&&pipe.format===destination.format&&pipe.samples===destination.samples,'target format');""")
s=s.replace('    const glass=!pipe.material','    const glass=!pipe.path&&!pipe.material')
s=s.replace('    if(pipe.material){','    if(pipe.path){\n      check(!this.depth&&!this.visibility,\'path visibility or depth\');\n    }else if(pipe.material){')
s=s.replace('      const size=index?','      const size=pipe.path?(firstInstance+instances)*24:index?')
s=s.replace('      if(color!==this.color&&(store&2||store===1&&color.loadOp===\'clear\')){',"""      if(color!==this.color&&this.draws.some(d=>d.pipe.slot&&this.colors[d.pipe.slot]===entry)){
        // The attachment clear writes only the selected color. Initialize
        // it once and preserve partial clears across changes of target.
        check(!resolve&&t.samples===1,'auxiliary resolve');
        if(color.loadOp==='clear')this.encoder.beginRenderPass({colorAttachments:[{...color,storeOp:'store'}]}).end();
      }else if(color!==this.color&&(store&2||store===1&&color.loadOp==='clear')){""")
s=s.replace('      else if(d.pipe.siri===70||d.barrier)splits++;','      else if(d.pipe.slot||d.pipe.siri===70||d.barrier)splits++;')
s=s.replace("      if(!(d.pipe.fetchColor||d.pipe.luma)&&(d.pipe.siri===70||d.barrier)){","""      if(d.pipe.slot){
        pass.end();
        const entry=this.colors[d.pipe.slot];
        pass=this.encoder.beginRenderPass({colorAttachments:[{...entry.color,loadOp:'load',storeOp:'store'}]});
        bind(d);
        if(d.index)pass.drawIndexed(d.count,d.instances,0,d.index.base,d.firstInstance);
        else pass.draw(d.count,d.instances,d.start,d.firstInstance);
        pass.end();
        if(entry.store&1)this.sync(entry.t,true);
        splits--;pass=begin(true);continue;
      }
      if(!(d.pipe.fetchColor||d.pipe.luma)&&(d.pipe.siri===70||d.barrier)){""")
p.write_text(s)
