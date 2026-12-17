from pathlib import Path
p=Path('app/material-pass.mjs')
s=Path('ca/earlyapp/material-pass.mjs').read_text()
s=s.replace('fn gaussian(uv:vec2f,dir:vec2f)->vec3f {','''// Reduce first. Sparse taps on the full-resolution image would alias
// fine glyphs into vertical stripes during the horizontal pass.
@fragment fn reduce(v:Vertex)->@location(0) vec4f {
  let dims=vec2f(textureDimensions(src));
  let step=vec2f(1.0,dims.x/dims.y)/(192.0*3.0);
  var sum=vec3f(0);
  for(var y=-1;y<=1;y++){
    for(var x=-1;x<=1;x++){
      sum+=textureSampleLevel(src,linearFilter,v.uv+vec2f(f32(x),f32(y))*step,0).rgb;
    }
  }
  return vec4f(sum/9.0,1.0);
}
fn gaussian(uv:vec2f,dir:vec2f)->vec3f {''')
s=s.replace('var i=-18;i<=18','var i=-24;i<=24').replace('exp(-0.016*','exp(-0.009*').replace('vec2f(1.0/144.0,0.0)','vec2f(1.0/192.0,0.0)')
s=s.replace('''  let dims=vec2f(textureDimensions(src));
  let c=gaussian(v.uv,vec2f(0.0,dims.x/(144.0*dims.y)));
  return vec4f(vivid(c,1.10)*0.125,1);''','''  let c=gaussian(v.uv,vec2f(0.0,1.0/f32(textureDimensions(src).y)));
  return vec4f(select(c,vivid(c,1.10)*0.125,v.index==5u),1);''')
s=s.replace('''    if(kind===OVERLAY){
      if(!pending||pending.filtered||pending.confirmed||!source||
         pending.w!==source.width||pending.h!==source.height||performance.now()>=pending.expires)return;
      this.preblur(pending,source);
      this.prepared++;
    }else if(!(this.kinds&bit)){''','''    if(kind!==OVERLAY&&!(this.kinds&bit)){''')
s=s.replace('''    this.kinds|=bit;''','''    this.kinds|=bit;
    if(!pending||pending.filtered||pending.confirmed||!source||
       pending.w!==source.width||pending.h!==source.height||performance.now()>=pending.expires)return;
    const appropriate=pending.view?(kind===BACKDROP||kind===GLASS||kind===LENS):kind===OVERLAY;
    if(appropriate){
      this.preblur(pending,source,kind);
      this.prepared++;
    }''')
s=s.replace('  preblur(pending,source){','  preblur(pending,source,kind){')
s=s.replace("const rows=image('Overlay horizontal blur');\n    let filtered;", "const rows=image('Material horizontal blur');\n    let reduced,filtered;")
s=s.replace("      filtered=image('Pre-composition overlay');","      reduced=image('Reduced visible source');\n      filtered=image('Pre-composition material');")
s=s.replace("label:'Filter overlay before fill'","label:'Filter backdrop before fill'").replace('pass.setBindGroup(0,bind);pass.draw(3);','pass.setBindGroup(0,bind);pass.draw(3,1,0,kind);')
s=s.replace('      filter(this.pipelines.prefilter,source,rows);','      filter(this.pipelines.reduce,source,reduced);\n      filter(this.pipelines.prefilter,reduced,rows);')
s=s.replace("      rows.destroy();","      reduced?.destroy();\n      rows.destroy();")
p.write_text(s)
p=Path('app/display.mjs')
s=Path('ca/earlyapp/display.mjs').read_text().replace('import {OVERLAY}', 'import {BACKDROP,GLASS,LENS,OVERLAY}')
start=s.index('    },kind=>{')
end=s.index('  resize() {',start)
s=s[:start]+'''    },kind=>this.materialCommand(kind));
    await this.blends.start();
  }
  materialCommand(kind) {
    if(!this.glassEnabled||!this.glass||!this.ctx||this.closed||document.hidden)return;
    const source=this.layers?.current||this.pendingSurface?null:this.texture;
    const {material,capture}=this.glass;
    const state=this.canvas.dataset;
    const pending=capture.pending;
    if(source){
      // A pull can span multiple refreshes. Pair the command with the
      // exact surface submitted to WebGPU, even without pointer input.
      if(kind===OVERLAY&&state.glass<4&&(pending?.view||!pending?.filtered&&!pending?.confirmed)){
        this.beginBackdrop();
      }else if((kind===GLASS||kind===BACKDROP||kind===LENS)&&state.glass==='0'&&
               !pending&&this.last.command==='SwapEnd'&&this.last.format==='bgra8unorm'){
        this.beginBackdrop(true);
      }
    }
    material.submit(kind,capture.pending,source);
    state.materialRequests=material.requests;
    state.materialKinds=material.kinds;
    state.prepared=material.prepared;
  }
'''+s[end:]
s=s.replace('  beginBackdrop() {','  beginBackdrop(view=false) {').replace('    capture.begin(this.last);','    capture.begin(this.last,performance.now(),view);').replace('capture.pending=null;},30000);','capture.pending=null;},view?6000:30000);')
p.write_text(s)
p=Path('app/backdrop.mjs')
s=Path('ca/earlyapp/backdrop.mjs').read_text()
s=s.replace('  begin({w,h,pixels,stride=w*4,format},now=performance.now()){','  begin({w,h,pixels,stride=w*4,format,swap},now=performance.now(),view=false){')
s=s.replace('      const r=c>>>16&255,g=c>>>8&255,b=c&255;','''      if(view){grid[i]=c&0xffffff;continue;}
      const r=c>>>16&255,g=c>>>8&255,b=c&255;''',1)
s=s.replace('    this.pending={grid,w,h,expires:now+30000};','''    this.pending={grid,w,h,view,swap,expires:now+(view?6000:30000)};
  }
  // An app can set up glass before it has presented any of its content.
  // Never assume a previous app is the backdrop. Require unchanged exposed
  // pixels AND independent source-over samples beneath every shape.
  matchesView(frame,plates,field,now=performance.now()){
    const p=this.pending;
    if(!p?.view||!p.filtered)return false;
    const {w,h,swap,pixels,stride=w*4}=frame;
    if(!field||!this.fresh||!frame.backdrop||frame.command!=='SwapEnd'||frame.format!=='bgra8unorm'||
       !p.swap||!swap||swap<=p.swap||swap-p.swap>4||now>=p.expires||p.w!==w||p.h!==h)return false;
    const words=new Uint32Array(pixels),cols=Math.ceil(w/8),live=samples(frame);
    if(!live||field.length!==p.grid.length||!plates.length)return false;
    const counts=new Uint32Array(plates.length);
    let exposed=0;
    for(let i=0;i<field.length;i++){
      const x=Math.min(w-1,i%cols*8+4),y=Math.min(h-1,Math.floor(i/cols)*8+4);
      const old=p.grid[i];
      if(live[i]&&field[i]===live[i]){
        const cell=live[i];
        if(Math.abs((cell&255)-(old>>>16))>4||
           Math.abs((cell>>>8&255)-(old>>>8&255))>4||
           Math.abs((cell>>>16&255)-(old&255))>4)return false;
        for(let j=0;j<plates.length;j++){
          const r=plates[j];
          if(x>=r.x&&x<r.x+r.w&&y>=r.y&&y<r.y+r.h&&
             materialColors[cell>>>24]===r.color)counts[j]++;
        }
      }else if(!plates.some(r=>x>=r.x-1&&x<r.x+r.w+1&&y>=r.y-1&&y<r.y+r.h+1)){
        if((words[y*(stride/4)+x]&0xffffff)!==old)return false;
        exposed++;
      }
    }
    return exposed>field.length*.5&&plates.every((r,i)=>counts[i]>=Math.max(12,r.w*r.h*.45/64));''')
s=s.replace('    if(!center&&this.pending?.confirmed)this.pending=null;','''    if(center&&this.pending?.view||!center&&this.pending?.confirmed)this.pending=null;''')
p.write_text(s)
p=Path('app/glass.mjs')
s=Path('ca/earlyapp/glass.mjs').read_text()
s=s.replace("pipeline('optics'),pipeline('prefilter')","pipeline('optics'),pipeline('reduce'),pipeline('prefilter')").replace('optics,prefilter,overlay','optics,reduce,prefilter,overlay')
s=s.replace('    this.early=!!(center&&samples&&pending?.matched&&pending.filtered);','''    this.early=center?!!(samples&&pending?.matched&&pending.filtered):
      this.capture.matchesView(frame,plates,samples);
    if(pending?.view&&!this.early)this.capture.pending=null;''')
s=s.replace('const top=center?0:', 'const top=center||this.early?0:')
p.write_text(s)
