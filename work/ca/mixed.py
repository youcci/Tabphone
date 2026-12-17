from pathlib import Path
p=Path('app/backdrop.mjs')
s=Path('ca/clean.mjs').read_text()
s=s.replace('''  // The secondary panel transport only carries a flattened picture.
  // At the start of a Control Center pull, keep one color sample per
  // 8x8 cell, quantized to the guest's 1/8 dim level. Never keep the frame.''','''  // One sample per 8x8 cell. Control Center uses the 1/8 dim level.
  // Ordinary glass needs undimmed BGRA samples for the separate check
  // against the next source-over draw. Never keep the full frame.''')
s=s.replace('''    // The full-screen prefilter has no holes. On local changes use
    // the masked field instead of carrying stale content through.
    p.matched=same>=seen*.995&&changed.every(n=>n<6);''','''    // A widget can update after we submit. Once a region diverges,
    // use the newer draw for that region for the rest of the pull.
    p.invalid??=new Uint8Array(8*16);
    for(let i=0;i<changed.length;i++)if(changed[i]>1)p.invalid[i]=1;''')
s=s.replace('      if(changed[bin]>1)verified[i]=0;','      if(p.invalid[bin])verified[i]=0;')
s=s.replace('    let count=0,fresh=0,disagree=0;', '''    const misses=original&&this.pending.filtered?new Uint16Array(8*16):null;
    let count=0,fresh=0,disagree=0;''')
s=s.replace('if(original&&this.pending.filtered){','if(misses){').replace('>3){disagree++;break;}', '>3){misses[bin]++;disagree++;break;}')
s=s.replace('''    if(original&&disagree>fresh*.025)this.pending.matched=false;''','''    if(misses){
      const p=this.pending;
      if(fresh>64&&disagree>=fresh*.9)p.invalid.fill(1);
      for(let i=0;i<misses.length;i++)if(misses[i]>1)p.invalid[i]=1;
      p.matched=!p.invalid.some(Boolean);
      p.mask=p.matched?null:validRegions(p.invalid);
    }''')
s+='''
// Leave a full bin of clearance around every dirty bin. The reduced
// texture is sampled bilinearly by the vertical blur. Keep its transition
// outside the affected area, including the edge of the Gaussian kernel.
function validRegions(invalid){
  const valid=new Uint8Array(8*16).fill(255);
  for(let i=0;i<invalid.length;i++){
    if(!invalid[i])continue;
    const x=i%8,y=i>>3;
    for(let j=Math.max(0,y-1);j<=Math.min(15,y+1);j++)
      valid.fill(0,j*8+Math.max(0,x-1),j*8+Math.min(8,x+2));
  }
  return valid.some(Boolean)?valid:null;
}
'''
s=s.replace('if(center&&this.pending?.view||!center&&this.pending?.confirmed)', 'if((center&&this.pending?.view)||(!center&&this.pending?.confirmed))')
p.write_text(s)
p=Path('app/glass.mjs')
s=Path('ca/clean-glass.mjs').read_text()
s=s.replace('struct Vertex {','''@group(0) @binding(6) var earlyField: texture_2d<f32>;
@group(0) @binding(7) var agreement: texture_2d<f32>;

struct Vertex {''')
s=s.replace('  return vec4f(sum.rgb/max(sum.a,0.0001),1);','''  let fresh=sum.rgb/max(sum.a,0.0001);
  if(g.plates[0].curve.y>1.5){
    let weight=textureSampleLevel(agreement,linearFilter,v.uv,0).r;
    let early=textureSampleLevel(earlyField,linearFilter,v.uv,0).rgb;
    return vec4f(mix(fresh,early,weight),1);
  }
  return vec4f(fresh,1);''')
s=s.replace('    this.samples?.destroy();','    this.agreement?.destroy();\n    this.samples?.destroy();')
i=s.index('    this.groups=[group(')
j=s.index('  shadeGroup(',i)
s=s[:i]+'''    this.agreement=d.createTexture({label:'Unchanged regions',size:[8,16],format:'r8unorm',
      usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
    this.groups=[group(this.pipelines.x,this.raw,[{binding:4,resource:this.samples.createView()}]),
      this.downGroup(this.samples),this.shadeGroup(this.blur)];
  }
  downGroup(field){
    return this.device.createBindGroup({layout:this.pipelines.y.getBindGroupLayout(0),entries:[
      {binding:0,resource:{buffer:this.params}},{binding:1,resource:this.rows.createView()},
      {binding:2,resource:this.sampler},{binding:6,resource:field.createView()},
      {binding:7,resource:this.agreement.createView()}]});
  }
'''+s[j:]
s=s.replace('    this.early=false;this.shaped=0;', '    this.early=this.mixed=false;this.shaped=0;')
s=s.replace('''    this.early=center?!!(samples&&pending?.matched&&pending.filtered):
      this.capture.matchesView(frame,plates,samples);
    if(pending?.view&&!this.early)this.capture.pending=null;
    if(samples&&!this.early)this.device.queue.writeTexture''','''    const full=center?!!(samples&&pending?.matched&&pending.filtered):
      this.capture.matchesView(frame,plates,samples);
    if(pending?.view&&!full)this.capture.pending=null;
    this.mixed=!!(center&&samples&&pending?.mask&&pending.filtered);
    this.early=full||this.mixed;
    if(this.mixed)this.device.queue.writeTexture({texture:this.agreement},pending.mask,{bytesPerRow:8},[8,16]);
    if(samples&&!full)this.device.queue.writeTexture''')
s=s.replace('this.values[13]=samples?1:0;','this.values[13]=this.mixed?2:samples?1:0;')
s=s.replace('''    if(!this.early)for(const [index,pipeline,target] of [[0,this.pipelines.x,this.rows],[1,this.pipelines.y,this.blur]]){
      const pass=render(target,'clear');
      pass.setPipeline(pipeline);pass.setBindGroup(0,this.groups[index]);pass.draw(3);pass.end();
    }''','''    if(!full){
      const filter=(pipeline,target,bind)=>{
        const pass=render(target,'clear');
        pass.setPipeline(pipeline);pass.setBindGroup(0,bind);pass.draw(3);pass.end();
      };
      filter(this.pipelines.x,this.rows,this.groups[0]);
      filter(this.pipelines.y,this.blur,this.mixed?this.downGroup(pending.filtered):this.groups[1]);
    }''')
s=s.replace('pass.setBindGroup(0,this.early?', 'pass.setBindGroup(0,full?')
p.write_text(s)
p=Path('app/display.mjs')
s=p.read_text().replace('          this.canvas.dataset.earlyBackdrop=+this.glass.early;','          this.canvas.dataset.earlyBackdrop=+this.glass.early;\n          this.canvas.dataset.mixedBackdrop=+this.glass.mixed;').replace("'prepared','earlyBackdrop','materialShapes'", "'prepared','earlyBackdrop','mixedBackdrop','materialShapes'")
p.write_text(s)
