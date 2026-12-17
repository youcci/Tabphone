from pathlib import Path
src=Path('sprint/from-app')
out=Path('app')
s=(src/'motion.mjs').read_text()
s=s.replace('''       !this.bridged&&now-this.changed<350){
      const a=this.active;
      const d=this.drag,c=this.closing;''','''       !this.bridged){
      const a=this.active;
      const d=this.drag,c=this.closing;
      // The first drag surface may precede the release or attachment.
      // Keep at most one such swap, and only with a recent pair of
      // matching planes. The renderer verifies the projected pixels.
      if(!a&&!c&&d?.planes&&now-d.at<1000&&this.previous===d.values){
        const [x,y,,scale,background]=d.values;
        this.bridged=true;
        return [x,y,scale,background];
      }
    }
    if(frame.command==='SwapEnd'&&frame.w===this.w&&frame.h===this.h&&
       !this.bridged&&now-this.changed<350){
      const a=this.active;
      const d=this.drag,c=this.closing;''')
(out/'motion.mjs').write_text(s)
s=(src/'layers.mjs').read_text()
s=s.replace('Math.min(480,Math.max(280,interval*1.35))','Math.min(520,Math.max(385,interval*1.55))')
(out/'layers.mjs').write_text(s)
s=(src/'display.mjs').read_text()
s=s.replace('''        // Combine an intermediate surface with the already scheduled
        // animation frame. A final guest swap always draws immediately.
        this.pendingUpload=true;
        if(!this.layers?.raf)this.draw();''','''        // Send the swap to the GPU as it arrives, even if a layer frame
        // is scheduled. A final guest swap always draws immediately.
        this.pendingUpload=true;
        this.draw();''')
(out/'display.mjs').write_text(s)
