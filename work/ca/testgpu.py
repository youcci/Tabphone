from pathlib import Path
p=Path('app/check-glass.mjs')
s=Path('ca/prev/app/check-glass.mjs').read_text()
s=s.replace('    const dim=surface(0x170811);','''    // Genuine command ordering: submit the underlay before showing the
    // opaque UI. A different hidden color must change the displayed tile.
    const direct=(frame,swap)=>({...frame,command:'SwapEnd',surface:7,swap});
    const before=surface(0x062654,'bgra8unorm',26);
    d.show(direct(before.frame,4));
    d.materialCommand(1);
    d.materialCommand(2);
    const prepared=+d.canvas.dataset.prepared;
    const bar=surface(0x062654,'bgra8unorm',26);
    bar.box(17,180,194,44,0x1c1c1e);
    d.show({...withBackdrop(bar.frame,0x02542606),swap:5});
    const matched=[+d.canvas.dataset.earlyBackdrop,+d.canvas.dataset.materialShapes];
    const appColor=read(d,[90,200])[0];
    d.show(direct(before.frame,6));
    d.materialCommand(2);
    d.show({...withBackdrop(bar.frame,0x0200ff00),swap:7});
    const stale=+d.canvas.dataset.earlyBackdrop;
    const actual=read(d,[90,200])[0];
    d.materialCommand(3);
    d.show(dark.frame);
    const lens=+d.canvas.dataset.materialShapes;
    const overlayTest=color=>{
      const prior=surface(0x4080ff,'bgra8unorm',26);
      prior.box(36,300,66,66,color);
      d.show(direct(prior.frame,8));
      d.materialCommand(5);
      d.materialCommand(4);
      const ready=+d.canvas.dataset.prepared;
      const after=surface(0x081020);
      for(let i=0;i<4;i++)after.box(36+84*i,300,66,66,0x636366);
      after.box(75,328,8,8,0xffffff,0);
      d.show(after.frame);
      const active=+d.canvas.dataset.earlyBackdrop;
      const result=read(d,[60,330],[79,332]);
      d.clearBackdrop();
      return {ready,active,result};
    };
    const warm=overlayTest(0xff0010),cool=overlayTest(0x00ff10);
    const dim=surface(0x170811);''')
s=s.replace('valid,behindRed,behindGreen,retained,rejected,floating};','valid,behindRed,behindGreen,retained,rejected,floating,prepared,matched,stale,actual,appColor,lens,warm,cool};')
s=s.replace('  assert.equal(result.count,', '''  assert.equal(result.prepared,1);
  assert.deepEqual(result.matched,[1,1]);
  assert.ok(result.appColor[2]>result.appColor[0]+35);
  assert.equal(result.stale,0);
  assert.ok(result.actual[1]>result.actual[0]+45);
  assert.equal(result.lens,2);
  assert.equal(result.warm.ready,3);
  assert.equal(result.cool.ready,4);
  for(const entry of [result.warm,result.cool]){
    assert.equal(entry.active,1);
    assert.deepEqual(entry.result[1],[255,255,255]);
  }
  assert.ok(result.warm.result[0][0]>result.cool.result[0][0]+45);
  assert.ok(result.cool.result[0][1]>result.warm.result[0][1]+45);
  console.log('Verified pre-composition glass, app backdrop acceptance and rejection, overlay tint, lens and glyphs.');
  assert.equal(result.count,''')
p.write_text(s)
