from pathlib import Path
p=Path('app/backdrop.mjs')
s=p.read_text()
a=s.index('  reset(){')
b=s.index('    const words=new Uint32Array(pixels),pitch=stride/4;',a)
s=s[:a]+'''  reset(){
    this.pending=null;
    this.clearField();
  }
  clearField(){
    this.field=this.scene=this.plates=null;
    this.count=this.fresh=this.prior=0;
  }
  // The secondary panel transport only carries a flattened picture.
  // At the start of a Control Center pull, keep one color sample per
  // 8x8 cell, quantized to the guest's 1/8 dim level. Never keep the frame.
  begin({w,h,pixels,stride=w*4,format},now=performance.now()){
    this.pending=null;
    if(w<300||h<300||w>2048||h>4096||stride%4||stride<4*w||
       (format&&format!=='bgra8unorm'&&format!=='rgba8unorm')||
       pixels.byteLength<stride*(h-1)+w*4||pixels.byteLength%4)return;
    const cols=Math.ceil(w/8),rows=Math.ceil(h/8);
    const grid=new Uint32Array(cols*rows),src=new Uint32Array(pixels);
    for(let i=0;i<grid.length;i++){
      const x=Math.min(w-1,i%cols*8+4),y=Math.min(h-1,Math.floor(i/cols)*8+4);
      const c=src[y*(stride/4)+x];
      const r=c>>>16&255,g=c>>>8&255,b=c&255;
      const lo=format==='bgra8unorm'?r:b,hi=format==='bgra8unorm'?b:r;
      grid[i]=0x03000000|((lo+4)>>3)|(((g+4)>>3)<<8)|(((hi+4)>>3)<<16);
    }
    this.pending={grid,w,h,expires:now+30000};
  }
  // Only accept the pull if a dense set of exposed, dimmed pixels
  // still matches the pre-gesture image. Exclude the status bar.
  confirm(w,h,cols,rgbAt){
    const p=this.pending;
    this.pending=null;
    if(!p||w!==p.w||h!==p.h)return;
    let seen=0,same=0,lit=0;
    for(let i=0;i<p.grid.length;i+=3){
      const x=i%cols*8+4,y=Math.floor(i/cols)*8+4;
      if(x>=w||y>=h||y<.09*h)continue;
      const rgb=rgbAt(x,y);
      const r=rgb>>>16,g=rgb>>>8&255,b=rgb&255;
      if(Math.max(r,g,b)>36)continue;
      const c=p.grid[i];
      seen++;
      if(Math.abs(r-(c&255))<=1&&Math.abs(g-(c>>>8&255))<=1&&Math.abs(b-(c>>>16&255))<=1){
        same++;
        if((r|g|b)>2)lit++;
      }
    }
    if(seen>=p.grid.length*.10&&same>=seen*.96&&lit>=12)return p.grid;
  }
  update(frame,plates,now=performance.now()){
    const incoming=samples(frame);
    const {w,h,pixels,stride=w*4,swap}=frame;
    if(this.pending&&(now>=this.pending.expires||w!==this.pending.w||h!==this.pending.h))this.pending=null;
    const center=plates[0]?.kind===MODULE;
    const direct=frame.command==='SwapEnd'&&frame.format==='bgra8unorm'&&frame.surface&&swap;
    const panel=center&&!frame.command&&!frame.format;
    if(!plates.length||(!incoming&&!this.field&&!(center&&this.pending))||(!direct&&!panel)||stride%4){
      this.clearField();
      return;
    }
'''+s[b:]
s=s.replace('    const stable=this.field', '''    const original=center&&this.confirm(w,h,cols,rgbAt);
    const stable=this.field''')
s=s.replace('(panel||swap>this.swap&&swap-this.swap<=8)', '(panel||this.swap===undefined||swap>this.swap&&swap-this.swap<=8)')
s=s.replace('if(!stable&&!incoming){this.reset();return;}','if(!stable&&!incoming&&!original){this.clearField();return;}')
s=s.replace('if(!prior&&!incoming){this.reset();return;}','if(!prior&&!incoming&&!original){this.clearField();return;}')
s=s.replace('const data=live?cell:prior?.[i];','const data=live?cell:(prior?.[i]||original?.[i]);')
s=s.replace('    if(!count){this.reset();return;}','    if(!count){this.clearField();return;}')
s=s.replace('    if(!panel)this.swap=swap;\n    this.panelCount=panel?this.panelCount+1:0;', '    this.swap=swap;')
s=s.replace('    this.count=this.fresh=this.prior=0;', '    this.count=this.fresh=0;')
s=s.replace('    const original=center&&this.confirm(w,h,cols,rgbAt);', '    const original=center?this.confirm(w,h,cols,rgbAt):null;')
p.write_text(s)
