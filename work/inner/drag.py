from pathlib import Path
src=Path('app/measure.mjs').read_text()
s=src.replace('  await page.evaluate(({measureLayers,realtime})=>{', '''  await page.evaluate(({measureLayers,realtime,trackDrag})=>{''').replace('  },{measureLayers:measure,realtime});',"""  },{measureLayers:measure,realtime,trackDrag:process.env.DRAG==='1'&&process.env.TRACK_DRAG==='1'});""")
s=s.replace('        const result=classify(frame);','''        const result=classify(frame);
        if(trackDrag&&frame.sent)result.grid=sampleGrid(frame);''')
s=s.replace('    function classify(pixels){','''    // Keep a small set of luminance samples from the icon rows of
    // real guest swaps only. The drag test measures horizontal motion
    // after the stroke to avoid adding work to each live frame.
    function sampleGrid({data,width,height,pitch,format}){
      if(width!==640||height!==1384)return;
      const scale=format==='rgba16float'?255:1;
      const grid=new Uint8ClampedArray(320*24);
      const bgra=format==='bgra8unorm';
      for(let j=0;j<24;j++)for(let x=0;x<320;x++){
        const i=(400+j*18)*pitch+x*8;
        grid[j*320+x]=scale*(.25*data[i]+.5*data[i+1]+.25*data[i+2]);
      }
      return grid;
    }
    function classify(pixels){'''.replace("      const bgra=format==='bgra8unorm';\n",""))
s=s.replace('    await page.waitForTimeout(1800);','''    await page.waitForTimeout(process.env.TRACK_DRAG==='1'?8000:1800);
    if(process.env.TRACK_DRAG==='1'){
      const moved=await page.evaluate(()=>{
        const start=window.tapped;
        const ref=window.framesSeen.findLast(f=>f.grid&&f.at<start)?.grid;
        if(!ref)throw Error('Missing direct Home reference');
        return window.framesSeen.filter(f=>f.grid&&f.posted>=start).map(f=>{
          const cost=dx=>{
            let err=0,n=0;
            for(let j=0;j<24;j++){
              for(let x=Math.max(12,-dx+3);x<Math.min(309,317-dx);x+=4){
                err+=Math.abs(ref[j*320+x]-f.grid[j*320+x+dx]);
                n++;
              }
            }
            return err/n;
          };
          const base=cost(0);
          let score=base,shift=0;
          for(let dx=-192;dx<=32;dx++){
            const err=cost(dx);
            if(err<score){score=err;shift=2*dx;}
          }
          return {ms:Math.round(f.at-start),shift,base:+base.toFixed(1),score:+score.toFixed(1)};
        });
      });
      console.log('Direct guest grid motion',JSON.stringify(moved));
    }''')
p=Path('inner/drag.mjs')
p.write_text(s)
