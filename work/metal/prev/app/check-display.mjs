// Browser integration test. No guest or disk files required.
import {Motion} from './motion.mjs';
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const {outputFiles:[code]}=await build({entryPoints:[fileURLToPath(new URL('./display.mjs',import.meta.url))],
  bundle:true,format:'iife',globalName:'PanelTest',write:false});
const browser=await chromium.launch({chromiumSandbox:true,channel:process.env.CHROME?undefined:'chromium',
  executablePath:process.env.CHROME||undefined});
try{
  const page=await browser.newPage({viewport:{width:640,height:800}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(new URL('./display.mjs',import.meta.url).href);
  await page.setContent('<style>canvas{display:block;width:100px;height:200px}</style><canvas></canvas>');
  await page.addScriptTag({content:code.text});
  const backend=await page.evaluate(async()=>{
    const c=document.querySelector('canvas');
    const display=window.display=new PanelTest.Display(c,b=>window.backend=b);
    await display.ready;
    window.pattern=()=>{
      const w=256,h=512;
      const data=new Uint32Array(w*h);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        data[y*w+x]=y<h/2?(x<w/2?0xff0000ff:0xff00ff00):(x<w/2?0xffff0000:0xffffffff);
      }
      return {w,h,pixels:data.buffer};
    };
    display.show(pattern());
    return window.backend;
  });
  assert.equal(backend,'WebGPU');
  const check=async()=>{
    const png=await page.locator('canvas').screenshot();
    const corners=await page.evaluate(async bytes=>{
      const bitmap=await createImageBitmap(new Blob([new Uint8Array(bytes)],{type:'image/png'}));
      const {width:w,height:h}=bitmap;
      const ctx=new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true});
      ctx.drawImage(bitmap,0,0);
      return [[10,10],[w-10,10],[10,h-10],[w-10,h-10]].map(([x,y])=>[...ctx.getImageData(x,y,1,1).data]);
    },Array.from(png));
    assert.deepEqual(corners,[[255,0,0,255],[0,255,0,255],[0,0,255,255],[255,255,255,255]]);
  };
  await check();
  await page.evaluate(()=>{display.canvas.style.cssText='width:320px;height:640px'});
  await page.waitForFunction(()=>display.canvas.width===320);
  await check();
  const stats=await page.evaluate(async()=>{
    const queue=display.device.queue;
    await queue.onSubmittedWorkDone();
    const frame={w:640,h:1384,pixels:new ArrayBuffer(640*1384*4)};
    new Uint8Array(frame.pixels).fill(128);
    const times=[];
    for(let i=0;i<65;i++){
      const start=performance.now();
      display.show(frame);
      await queue.onSubmittedWorkDone();
      if(i>=5)times.push(performance.now()-start);
    }
    display.show(pattern());
    times.sort((a,b)=>a-b);
    return {median:times[29],p95:times[56]};
  });
  console.log('60 RGBA frames at 640 × 1384, upload through GPU completion in ms',stats);
  await check();
  for(const format of ['bgra8unorm','rgba16float']){
    await page.evaluate(format=>{
      const {pixels,w,h}=pattern();
      const rgb=new Uint8Array(pixels),half=format==='rgba16float';
      const stride=w*(half?8:4)+24;
      const out=new ArrayBuffer(h*stride-24);
      const dst=half?new Float16Array(out):new Uint8Array(out);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const i=(y*w+x)*4;
        const [r,g,b]=rgb.subarray(i,i+3);
        dst.set(half?[r/255,g/255,b/255,0]:[b,g,r,0],y*stride/dst.BYTES_PER_ELEMENT+x*4);
      }
      display.show({w,h,pixels:out,command:'SwapEnd',surface:24,swap:5,format,stride});
    },format);
    await check();
    assert.equal(await page.evaluate(()=>display.texture.format),format);
  }
  // An unrelated swap cancels even an in-flight composition.
  await page.waitForFunction(()=>display.layers.pipeline);
  await page.evaluate(()=>{
    window.geometry={expanding:false,origin:[0.5,0.5,1],values:[0.35,0.4,0.75,0.48,0.94,1]};
    display.layers.move({...geometry,seconds:0,velocity:[0,0,0,-0.5]});
  });
  await page.waitForFunction(()=>display.layers.frames>=2);
  assert.equal(await page.evaluate(()=>display.canvas.dataset.transition),'collapse');
  assert.ok(await page.evaluate(()=>{
    const layers=display.layers,scale=layers.tracks[3];
    layers.move({...geometry,radius:.05,seconds:.085});
    const unchanged=!!scale&&scale===layers.tracks[3]&&layers.tracks[6].started>scale.started;
    layers.move({...geometry,radius:.05,seconds:.1,values:[.35,.4,.75,.32,.94,1]});
    const next=layers.tracks[3];
    const now=layers.samples[3].at;
    const elapsed=now-Math.max(now-1000/60,layers.presentedAt);
    return unchanged&&next.v0===-.5&&next.dt===.1&&
      Math.abs(now-next.started-elapsed)<1e-5;
  }));
  await page.evaluate(()=>{
    display.show({...pattern(),command:'SwapEnd',swap:7});
    window.finishedFrames=display.layers.frames;
  });
  await page.waitForTimeout(330);
  await check();
  assert.ok(await page.evaluate(()=>!display.layers.current&&display.layers.frames===finishedFrames));
  // Synthetic foreground over a background stripe. A scale of .88
  // projects the stripe at source x=.15 to output x=.102. The source
  // window's old footprint must not show through the uncovered region.
  const projected=await page.evaluate(async()=>{
    const w=256,h=512;
    const pixels=new Uint32Array(w*h);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const window=x>=64&&x<192&&y>=128&&y<384;
      pixels[y*w+x]=window?0xff00ffff:x>=36&&x<41?0xff00ff00:0xffff0000;
    }
    display.show({w,h,pixels:pixels.buffer,command:'SwapEnd',swap:8});
    const layers=display.layers;
    const input={expanding:false,origin:[.5,.5,.5],backgroundOrigin:.88,
      values:[.5,.5,1,.25,1,1],radius:0};
    layers.move(input);
    const borders=layers.borders;
    const sampler=new OffscreenCanvas(320,640).getContext('2d',{willReadFrequently:true});
    const sample=x=>[...sampler.getImageData(x,320,1,1).data];
    // Sample in the frame that drew the final geometry.
    const draw=display.draw.bind(display);
    let colors;
    display.draw=()=>{
      draw();
      sampler.drawImage(display.canvas,0,0);
      colors=[32,48,100,160].map(sample);
    };
    await new Promise(resolve=>{
      const wait=()=>layers.raf?requestAnimationFrame(wait):resolve();
      requestAnimationFrame(wait);
    });
    const cached=layers.borders===borders&&layers.filter===null;
    display.draw=draw;
    display.show({...pattern(),command:'SwapEnd',swap:9});
    return {colors,cached,released:layers.borders===null};
  });
  assert.ok(projected.cached&&projected.released);
  const [stripe,original,hole,center]=projected.colors;
  assert.deepEqual(stripe,[0,255,0,255]);
  assert.deepEqual(original,[0,0,255,255]);
  assert.ok(hole[2]>150&&hole[0]<16&&hole[1]<16,JSON.stringify(hole));
  assert.deepEqual(center,[255,255,0,255]);
  await check();
  // Drive the real matcher and WebGPU renderer together. The raster
  // thread can publish a drag surface before and after the icon release,
  // then detach the scale modifier on a later swap.
  const motion=new Motion();
  const surface={w:256,h:512,command:'SwapEnd'};
  const sequence=[];
  let at=0;
  function swap(){
    sequence.push({type:'frame',rebase:motion.swap(surface,at)});
  }
  function consume(ms,...rows){
    at=ms;
    const packet=motion.consume(new Float64Array(rows.flatMap(r=>r.concat(Array(8-r.length).fill(0)))),at);
    if(packet)sequence.push(packet);
  }
  swap();
  const plane=id=>[4,4,.5,id,128,204,256,512];
  const icon=id=>[4,4,.16,id,120,150,256,256];
  consume(10,[4,4,.88,6,128,256,256,512],plane(5),plane(7));
  at=740;
  swap();
  consume(755,icon(5),icon(7));
  at=780;
  swap();
  const track=(id,field,layer,values)=>[
    [3,4,id,field,...values],
    [1,4,id,layer,...(layer===6?[128,256,256,512]:[120,150,256,256])]
  ];
  consume(830,...track(11,604,5,[128,204]),...track(12,84,5,[0,0,256,512]),
    ...track(13,753,5,[.5]),...track(14,753,6,[.88]));
  consume(1730,[3,4,14,753,.9976]);
  at=1840;
  swap();
  consume(1940,[2,4,13,5]);
  const continuity=await page.evaluate(async rows=>{
    const {layers}=display;
    const kept=[];
    let swap=0;
    for(const row of rows){
      if(row.type==='motion'){
        layers.move(row);
        continue;
      }
      const w=256,h=512;
      const pixels=new Uint32Array(w*h).fill(0xff00ffff);
      if(swap)for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        if(x<64||x>=192||y<76||y>=332)pixels[y*w+x]=0xffff0000;
      }
      display.show({w,h,command:'SwapEnd',swap:++swap,pixels:pixels.buffer,rebase:row.rebase});
      if(swap>1){
        await new Promise(resolve=>requestAnimationFrame(resolve));
        await display.device.queue.onSubmittedWorkDone();
        kept.push(!!layers.current&&layers.origin[2]===.5&&!display.pendingSurface);
      }
    }
    const scale=layers.target?.[4];
    // A mismatched live surface must not become the source of a late
    // modifier from the preceding window, even if a rebase was offered.
    const rebase=rows.find(row=>row.rebase).rebase;
    const final=new Uint32Array(256*512).fill(0xff00ff00);
    display.show({w:256,h:512,command:'SwapEnd',swap:++swap,pixels:final.buffer,rebase});
    if(layers.current)throw Error('Mismatched surface accepted');
    const late=rows.findLast(row=>row.type==='motion');
    layers.move({...late,values:[...late.values.slice(0,4),.998,1]});
    await new Promise(resolve=>requestAnimationFrame(resolve));
    await display.device.queue.onSubmittedWorkDone();
    const finished=!layers.current;
    display.show({...pattern(),command:'SwapEnd',swap:++swap});
    return {kept,scale,finished};
  },sequence);
  assert.deepEqual(continuity,{kept:[true,true,true],scale:.9976,finished:true});
  await check();
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await page.evaluate(()=>{display.layers.move(geometry);return display.layers.current;}),null);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>{
    display.layers.move(geometry);
    display.device.destroy();
  });
  await page.waitForFunction(()=>backend==='Canvas');
  await check();
  await page.evaluate(async()=>{
    display.close();
    Object.defineProperty(navigator,'gpu',{value:undefined});
    window.backend=null;
    const d=new PanelTest.Display(document.querySelector('canvas'),b=>window.backend=b);
    await d.ready;
    d.show(pattern());
  });
  assert.equal(await page.evaluate(()=>window.backend),'Canvas');
  await check();
  assert.deepEqual(errors,[]);
  console.log('Verified RGBA, padded BGRA and RGhA swaps, layers, drag and release swaps, delayed detach, late unmatched update, background projection, cancellation, reduced motion, resize, device loss and software fallback.');
}finally{await browser.close();}
