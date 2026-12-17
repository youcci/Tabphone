// Optional local integration test. Pass a compatible Carryseed data.img.
// Only attach the file to the browser. Do not copy out library or shader data.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import path from 'node:path';

const {outputFiles:[code]}=await build({stdin:{
  resolveDir:fileURLToPath(new URL('../app/',import.meta.url)),
  contents:"export {Display} from './display.mjs'; export {home} from './glass-fixture.mjs'; export {translateGlass} from './metal.mjs';"
},bundle:true,format:'iife',globalName:'PanelTest',write:false});
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',req=>{if(/^https?:/.test(req.url()))errors.push('Unexpected request');});
  await page.goto(new URL('../Tabphone.html',import.meta.url).href);
  await page.addScriptTag({content:code.text});
  await page.evaluate(()=>{document.querySelector('#picker').onchange=null;});
  await page.setInputFiles('#picker',path.resolve(process.argv[2]));
  const result=await page.evaluate(async()=>{
    const {Display,home,translateGlass}=PanelTest;
    const bytes=id=>Uint8Array.fromBase64(document.getElementById(id).textContent);
    const input=document.querySelector('#picker').files[0];
    const canvas=document.createElement('canvas');
    canvas.style='width:390px;height:844px';
    document.body.append(canvas);
    const display=new Display(canvas,()=>{});
    await display.ready;
    if(!display.glass)throw Error('Requires WebGPU');
    const ctx=new OffscreenCanvas(390,844).getContext('2d',{willReadFrequently:true});
    const render=(format='rgba8unorm',color=0x168dd8)=>{
      display.show(home(color,format,10));
      ctx.drawImage(canvas,0,0);
      return [[140,784],[66,784],[194,702],[30,500],[140,739]].map(([x,y])=>[...ctx.getImageData(x,y,1,1).data].slice(0,3));
    };
    const fallback=render();
    const source=await translateGlass(input,bytes('metal-worker'),bytes('metal-wasm'),new AbortController().signal);
    const results=[];
    for(let i=0;i<4;i++){
    try{
    await display.glass.installMetal(source[i]);
    const blue=render(),plates=canvas.dataset.metal,bgra=render('bgra8unorm'),red=render('rgba8unorm',0xdf3214);
    display.setGlass(false);
    const off=render();
    display.setGlass(true);
    const colors=[0xffffff,0x808080,0xff0000,0x00ff00,0x0000ff,0xffff00,0x000000];
    const gamut=colors.map(c=>render('rgba8unorm',c)[0]);
    results.push({i,gamut});
    }catch(error){results.push({i,error:error.message.slice(0,200)});}
    }
    return JSON.stringify(results);
    display.close();
    return {fallback,blue,bgra,red,off,plates};
  });
  assert.deepEqual(errors,[]);
  console.log(result);
}finally{await browser.close();}