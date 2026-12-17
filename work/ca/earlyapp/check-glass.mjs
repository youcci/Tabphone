// Hardware WebGPU pixel checks using synthetic surfaces, without an iOS image.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {build} from 'esbuild';

const {outputFiles:[code]}=await build({stdin:{
  resolveDir:fileURLToPath(new URL('.',import.meta.url)),
  contents:"export {Display} from './display.mjs'; export {home,surface,withBackdrop} from './glass-fixture.mjs';"
},bundle:true,format:'iife',globalName:'PanelTest',write:false});
const browser=await chromium.launch({chromiumSandbox:true,channel:process.env.CHROME?undefined:'chromium',
  executablePath:process.env.CHROME||undefined});
try{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.goto(new URL('./display.mjs',import.meta.url).href);
  await page.setContent('<style>body{margin:0}canvas{display:block;width:390px;height:844px}</style><canvas></canvas>');
  await page.addScriptTag({content:code.text});
  const result=await page.evaluate(async()=>{
    const {Display,home,surface,withBackdrop}=PanelTest;
    const init=async()=>{
      const d=new Display(document.querySelector('canvas'),s=>window.backend=s);
      await d.ready;
      return d;
    };
    const d=await init();
    if(!d.glass)throw Error('Requires WebGPU with glass enabled');
    const ctx=new OffscreenCanvas(390,844).getContext('2d',{willReadFrequently:true});
    function read(display,...points){
      ctx.drawImage(display.canvas,0,0);
      return points.map(([x,y])=>[...ctx.getImageData(x,y,1,1).data].slice(0,3));
    }
    const checks=[[140,784],[66,784],[194,702],[30,500]];
    const photo=()=>read(d,...checks);
    const blue=home();
    d.show(blue);
    const on=photo(),count=d.canvas.dataset.glass;
    d.draw();
    const repeat=photo();
    d.setGlass(false);
    const off=photo(),disabled=d.canvas.dataset.glass===undefined;
    d.setGlass(true);
    const restored=photo();
    const returned=d.show(home(0xe93b22,'bgra8unorm',26));
    const red=photo();
    const unchanged=returned===blue.pixels && new Uint32Array(returned)[784*390+140]===0xfff7f2f2;
    d.show(surface(0x161622,'bgra8unorm',26).frame);
    const clear=photo(),empty=d.canvas.dataset.glass;
    // Both swaps have identical resolved blue pixels. Only the hidden
    // colors differ. Check the real shader output, including an opaque icon.
    const guest=home(0x168dd8,'bgra8unorm',26);
    d.show(withBackdrop(guest,0x010000ff));
    const behindRed=photo(),valid=+d.canvas.dataset.captured;
    d.show({...withBackdrop(guest,0x0100ff00),swap:2});
    const behindGreen=photo();
    d.show({...guest,command:'SwapEnd',swap:3,surface:1});
    const retained=photo();
    d.show(guest);
    const rejected=photo();
    const capsule=surface(0x161622,'bgra8unorm');
    capsule.box(18,114,208,42,0x1c1c1e);
    d.show(withBackdrop(capsule.frame,0x0200ff00));
    const floating=read(d,[122,135],[122,190]);
    const dark=surface(0);
    dark.box(22,760,346,64,0x1c1c1e);
    dark.box(26,764,98,56,0x3a3a3c);
    d.show(dark.frame);
    const tab=read(d,[66,792],[200,792]);
    const dim=surface(0x170811);
    for(let i=0;i<4;i++)dim.box(36+84*i,300,66,66,0x636366);
    dim.box(64,328,10,10,0xffffff,0);
    dim.box(75,328,10,10,0x040608,0);
    d.show(dim.frame);
    const center=read(d,[55,330],[69,333],[79,333]),tiles=d.canvas.dataset.glass;
    d.device.destroy();
    await new Promise((resolve,reject)=>{
      const timer=setInterval(()=>{
        if(window.backend==='Canvas'){clearInterval(timer);clearTimeout(limit);resolve();}
      },10);
      const limit=setTimeout(()=>{clearInterval(timer);reject(Error('Device loss timeout'));},4000);
    });
    const recovered=read(d,[55,330],[69,333],[79,333]);
    d.close();
    // Optional pipelines can fail independently of display and compute.
    const build=GPUDevice.prototype.createRenderPipelineAsync;
    GPUDevice.prototype.createRenderPipelineAsync=function(desc){
      if(desc.label==='Glass across')return Promise.reject(Error('Test glass failure'));
      return build.call(this,desc);
    };
    const basic=await init();
    GPUDevice.prototype.createRenderPipelineAsync=build;
    basic.show(home());
    const fallback={backend:window.backend,disabled:!basic.glass,pixels:read(basic,...checks)};
    basic.close();
    return {on,off,repeat,count,disabled,restored,red,unchanged,empty,clear,tab,center,tiles,recovered,fallback,
      valid,behindRed,behindGreen,retained,rejected,floating};
  });
  assert.equal(result.count,'2');
  assert.equal(result.disabled,true);
  assert.deepEqual(result.on,result.repeat);
  assert.deepEqual(result.on,result.restored);
  assert.deepEqual(result.off,[[242,242,247],[34,207,84],[255,255,255],[22,141,216]]);
  assert.deepEqual(result.on.slice(1),result.off.slice(1));
  assert.ok(result.on[0][2]>result.on[0][0]+60);
  assert.ok(result.red[0][0]>result.red[0][2]+60);
  assert.ok(result.unchanged);
  assert.equal(result.empty,'0');
  assert.deepEqual(result.clear,Array(4).fill([22,22,34]));
  assert.ok(result.valid>150);
  assert.ok(result.behindRed[0][0]>result.behindRed[0][1]+50);
  assert.ok(result.behindGreen[0][1]>result.behindGreen[0][0]+50);
  assert.deepEqual(result.behindGreen.slice(1),result.off.slice(1));
  assert.deepEqual(result.retained,result.behindGreen);
  assert.deepEqual(result.rejected,result.on);
  assert.ok(result.floating[0][1]>result.floating[0][0]+45);
  assert.deepEqual(result.floating[1],[22,22,34]);
  assert.ok(result.tab[0][0]>result.tab[1][0]+20);
  assert.equal(result.tiles,'4');
  assert.deepEqual(result.recovered,[[99,99,102],[255,255,255],[4,6,8]]);
  assert.deepEqual(result.center.slice(1),result.recovered.slice(1));
  assert.ok(result.center[0][0]>result.center[0][1]+20);
  assert.deepEqual(result.fallback,{backend:'WebGPU',disabled:true,pixels:result.off});
  assert.deepEqual(errors,[]);
  console.log('Verified live backdrop colors, glyphs, tab selection, tiles, redraw, toggle, unmatched swaps, shader failure and device loss.');
}finally{await browser.close();}
