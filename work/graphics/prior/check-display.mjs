// Browser integration test. No guest or disk files required.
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
  await page.evaluate(()=>display.device.destroy());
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
  console.log('Verified WebGPU image, resize, device loss and software fallback.');
}finally{await browser.close();}
