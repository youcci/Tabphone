from pathlib import Path
p=Path('app/ui.js');s=p.read_text()
s=s.replace("'processedPixels','swap'", "'processedPixels','layerFrames','transition','swap'")
s=s.replace('function receive({data:d}){','''function layerUpdate(d){
  display?.layers?.move(d);
  const c=$('screen');
  if(c.dataset.swap&&display?.ctx){
    const stage=c.dataset.transition?'Layers':'SwapEnd';
    $('format').textContent='WebGPU · '+stage+' · '+c.dataset.w+' × '+c.dataset.h;
  }
}
function receive({data:d}){''')
s=s.replace('if(!paused&&videoOn)display?.layers?.move(d);','if(!paused&&videoOn)layerUpdate(d);')
s=s.replace('display?.layers?.move({cancel:true});','layerUpdate({cancel:true});')
s=s.replace('  saving=true;controls();', '  layerUpdate({cancel:true});\n  saving=true;controls();')
p.write_text(s)
p=Path('app/check-display.mjs');s=p.read_text()
s=s.replace('  await page.evaluate(()=>display.device.destroy());','''  // An in-flight composition must never outlive a genuine guest swap.
  await page.waitForFunction(()=>display.layers.pipeline);
  await page.evaluate(()=>{
    window.geometry={expanding:false,origin:[0.5,0.5,1],values:[0.35,0.4,0.75,0.48,0.94,1]};
    display.layers.move(geometry);
  });
  await page.waitForFunction(()=>display.layers.frames>=2);
  assert.equal(await page.evaluate(()=>display.canvas.dataset.transition),'collapse');
  await page.evaluate(()=>{
    display.show({...pattern(),command:'SwapEnd',swap:7});
    window.finishedFrames=display.layers.frames;
  });
  await page.waitForTimeout(330);
  await check();
  assert.ok(await page.evaluate(()=>!display.layers.current&&display.layers.frames===finishedFrames));
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await page.evaluate(()=>{display.layers.move(geometry);return display.layers.current;}),null);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>{
    display.layers.move(geometry);
    display.device.destroy();
  });''')
s=s.replace('swaps, resize, device loss', 'swaps, layers, cancellation, reduced motion, resize, device loss')
p.write_text(s)
p=Path('app/measure.mjs');s=p.read_text()
s=s.replace('  await page.evaluate(()=>{\n    // This listener','  await page.evaluate(measureLayers=>{\n    // This listener',1)
s=s.replace('      let pending;', '''      let pending,layer;
      // Optional readback test only. Hash a downsample of the presented
      // canvas and time completion separately from authoritative swaps.
      if(measureLayers){
        window.movement=[];
        const sampler=new OffscreenCanvas(100,216).getContext('2d',{willReadFrequently:true});
        const buffer=gpu.writeBuffer;
        gpu.writeBuffer=function(target,...rest){
          if(target.label==='Layer geometry')layer=()=>{
            const kind=screen.dataset.transition;
            sampler.drawImage(screen,0,0,100,216);
            let hash=0;
            for(const x of sampler.getImageData(0,0,100,216).data)hash=Math.imul(hash^x,0x01000193);
            this.onSubmittedWorkDone().then(()=>window.movement.push({at:performance.now(),kind,hash}));
          };
          return buffer.call(this,target,...rest);
        };
      }''')
s=s.replace('        if(!pending)return;', '        if(layer){layer();layer=null;}\n        if(!pending)return;')
s=s.replace('  });\n  const wait=async key=>','  },process.env.LAYERS===\'1\');\n  const wait=async key=>')
s=s.replace('    const times=await page.evaluate', '''    if(process.env.LAYERS==='1'){
      const movement=await page.evaluate(()=>window.movement);
      for(const kind of ['expand','collapse']){
        const frames=movement.filter(x=>x.kind===kind);
        const distinct=new Set(frames.map(x=>x.hash)).size;
        const ms=frames.at(-1)?.at-frames[0]?.at;
        const gap=Math.max(0,...frames.slice(1).map((x,i)=>x.at-frames[i].at));
        const fps=ms>0?(distinct-1)*1000/ms:0;
        console.log(kind,{distinct,ms,fps,maxGapMs:gap});
        assert.ok(distinct>=2&&fps>=15,'Below 15 FPS during '+kind);
      }
    }
    const times=await page.evaluate''')
p.write_text(s)
