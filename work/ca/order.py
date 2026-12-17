from pathlib import Path
p=Path('app/display.mjs')
s=p.read_text()
s="import {OVERLAY} from './material-pass.mjs';\n"+s
s=s.replace('''      material.submit(kind,capture.pending,capture.pending?.frameId===this.frameId?source:null);''','''      // A pull can span several refreshes. Pair the command with the
      // exact surface submitted to WebGPU, even without pointer input.
      if(kind===OVERLAY&&source&&!capture.pending?.filtered&&!capture.pending?.confirmed&&
         this.canvas.dataset.glass<4&&!document.hidden)this.beginBackdrop();
      material.submit(kind,capture.pending,source);''')
s=s.replace('''  pull(phase,x,y) {''','''  beginBackdrop() {
    const capture=this.glass.capture;
    capture.begin(this.last);
    clearTimeout(this.pullTimeout);
    this.pullTimeout=setTimeout(()=>{capture.pending=null;},30000);
  }
  pull(phase,x,y) {''')
s=s.replace('''        capture.begin(this.last);
        if(capture.pending)capture.pending.frameId=this.frameId;
        clearTimeout(this.pullTimeout);
        this.pullTimeout=setTimeout(()=>{capture.pending=null;},30000);''','''        this.beginBackdrop();''').replace('    this.frameId=(this.frameId||0)+1;\n','')
p.write_text(s)
p=Path('app/backdrop.mjs')
s=p.read_text().replace('confirm(w,h,cols,rgbAt){','confirm(w,h,cols,rgbAt,plates){').replace('this.confirm(w,h,cols,rgbAt):null','this.confirm(w,h,cols,rgbAt,plates):null')
s=s.replace('      const rgb=rgbAt(x,y);','''      // Text and dark glyphs inside a module are not exposed background.
      if(plates.some(r=>x>=r.x-2&&x<r.x+r.w+2&&y>=r.y-2&&y<r.y+r.h+2))continue;
      const rgb=rgbAt(x,y);''',1)
p.write_text(s)
