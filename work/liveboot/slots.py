from pathlib import Path
p=Path("app/metal-render.mjs")
s=p.read_text()
a=s.index('    if(pipe.fetchColor||pipe.luma){')
b=s.index('    if(pipe.path){',a)
s=s[:a]+'''    // A read from the inactive attachment can sample its stored contents
    // directly. Reading the current draw target needs a pre-draw snapshot.
    let snapshot;
    const fetch=(slot,binding)=>{
      const entry=this.colors[slot],t=entry?.t;
      check(t?.samples===1&&t.width===this.target.width&&t.height===this.target.height,'framebuffer attachment');
      if(slot!==(pipe.slot||0)){
        entries.push({binding,resource:gpuView(t,0,1,entry.slice)});
        return;
      }
      this.snapshots??=[];
      if(!this.snapshots[slot]){
        this.reserve(t.width*t.height*t.bpp);
        this.snapshots[slot]=gpu.createTexture({size:[t.width,t.height],format:t.format,
          usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
        this.scratch.push(this.snapshots[slot]);
      }
      snapshot=this.snapshots[slot];
      entries.push({binding,resource:snapshot.createView()});
    };
    if(pipe.fetchColor||pipe.luma)fetch(0,3);
    if(pipe.readMask)fetch(1,8);
'''+s[b:]
i=s.index('      if(pipe.readMask){')
j=s.index('      if(pipe.aux){',i)
s=s[:i]+s[j:]
s=s.replace('this.draws.push({pipe,pipeline,barrier:', 'this.draws.push({pipe,pipeline,snapshot,barrier:')
s=s.replace('      if((d.pipe.fetchColor||d.pipe.luma))splits+=d.count/3;', '      if(d.snapshot&&!d.pipe.slot)splits+=d.count/3;')
s=s.replace('    check(!this.prior||!this.depth,','    check(!this.snapshots||!this.depth,')
i=s.index('    for(const d of this.draws){\n      if(d.pipe.slot)')
j=s.index('    pass.end();\n    queries?.resolve();',i)
s=s[:i]+'''    for(const d of this.draws){
      const auxiliary=d.pipe.slot?this.colors[d.pipe.slot]:null;
      const draw=(first,count)=>{
        bind(d);
        if(d.index)pass.drawIndexed(count,d.instances,first,d.index.base,d.firstInstance);
        else pass.draw(count,d.instances,d.start+first,d.firstInstance);
        if(d.offset!==undefined)pass.endOcclusionQuery();
      };
      if(auxiliary)check(!this.depth&&!queries,'auxiliary state');
      if(!auxiliary&&!d.snapshot&&(d.pipe.siri===70||d.barrier)){
        pass.end();
        if(d.pipe.siri===70)snapshotSamples(this);
        splits--;
        pass=begin(true);
      }
      if(!auxiliary&&!d.snapshot){draw(0,d.count);continue;}
      // Read the previous result before each potentially overlapping
      // triangle. Preserve primary color while drawing into the mask.
      if(d.snapshot)check(d.instances===1&&d.count%3===0&&(copies+=d.count/3)<=64,'framebuffer fetch limit');
      const step=d.snapshot?3:d.count;
      for(let i=0;i<d.count;i+=step){
        pass.end();
        if(d.snapshot){
          const {t,slice}=auxiliary||this.colors[0];
          this.encoder.copyTextureToTexture({texture:t.handle,mipLevel:t.baseMip||0,origin:[0,0,(t.baseSlice||0)+slice]},
            {texture:d.snapshot},[t.width,t.height]);
        }
        if(auxiliary){
          pass=this.encoder.beginRenderPass({colorAttachments:[{...auxiliary.color,loadOp:'load',storeOp:'store'}]});
        }else{splits--;pass=begin(true);}
        draw(i,step);
      }
      if(auxiliary){
        pass.end();
        if(auxiliary.store&1)this.sync(auxiliary.t,true);
        splits--;pass=begin(true);
      }
    }
'''+s[j:]
p.write_text(s)
