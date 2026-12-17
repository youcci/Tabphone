from pathlib import Path
src=Path('app/motion.mjs')
s=src.read_text().replace('''    if(frame.command==='SwapEnd'&&frame.w===this.w&&frame.h===this.h&&
       !this.bridged){
      const a=this.active;
      const d=this.drag,c=this.closing;''','''    const same=frame.command==='SwapEnd'&&frame.w===this.w&&frame.h===this.h&&!this.bridged;
    const a=this.active,d=this.drag,c=this.closing;
    if(same){''').replace('''    if(frame.command==='SwapEnd'&&frame.w===this.w&&frame.h===this.h&&
       !this.bridged&&now-this.changed<350){
      const a=this.active;
      const d=this.drag,c=this.closing;''','''    if(same&&now-this.changed<350){''')
src.write_text(s)
src=Path('app/display.mjs')
s=src.read_text().replace('''      if(this.pendingUpload){
        const {w,h,pixels,stride}=this.last;
        this.device.queue.writeTexture({texture:this.texture},pixels,{bytesPerRow:stride||4*w},[w,h]);
        this.pendingUpload=false;
      }''','''      this.pendingUpload=false;''')
s=s.replace('''        // Combine an intermediate surface with the already scheduled
        // animation frame. A final guest swap always draws immediately.
        this.pendingUpload=true;
        if(!this.layers?.raf)this.draw();''','''        // Stage the new surface before the next animation callback.
        // writeTexture snapshots its input, so the prior pixel buffer
        // can return to the worker before the render pass is submitted.
        this.device.queue.writeTexture({texture:this.texture},frame.pixels,
          {bytesPerRow:frame.stride||4*w},[w,h]);
        this.pendingUpload=true;
        if(!this.layers?.raf)this.draw();''')
s=s.replace('''    // A pending upload always reads this.last. Only the superseded
    // buffer goes back to the worker. Retain the newest for GPU loss.''','''    // Retain the newest CPU buffer for device loss and plane matching.''')
src.write_text(s)
src=Path('app/layers.mjs')
s=src.read_text().replace('''      // source was displayed at the last tick, not at packet arrival.''','''      // source was displayed at the last tick.''')
src.write_text(s)
src=Path('app/tests.mjs')
s=src.read_text()
a=s.index("test('a swap can interrupt attachment")
s=s[:a]+'''test('a fresh two-plane drag proposes one matching swap before release',()=>{
  const plane=id=>[4,4,.65,id,160,301,320,692];
  for(const [frame,elapsed,match] of [
    [directFrame,750,true],[directFrame,1001,false],
    [{...directFrame,w:641},10,false],[{...directFrame,command:'Panel'},10,false]
  ]){
    const m=layerMotion();
    const drag=feed(m,[4,4,.88,6,160,346,320,692],plane(7),plane(8));
    assert.ok(drag.drag);
    const at=m.drag.at+elapsed;
    assert.deepEqual(m.swap(frame,at),match?[.5,301/692,.65,.88]:undefined);
    assert.equal(m.swap(frame,at+10),undefined);
  }
  const m=layerMotion();
  feed(m,[4,4,.88,6,160,346,320,692],plane(7),plane(7));
  assert.equal(m.swap(directFrame),undefined);
});
'''+s[a:]
src.write_text(s)
