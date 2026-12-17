// Optional local integration test. Pass a compatible Carryseed data.img.
// Only attach the file to the browser. Do not copy out library or shader data.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import path from 'node:path';

const {outputFiles:[code]}=await build({stdin:{
  resolveDir:fileURLToPath(new URL('.',import.meta.url)),
  contents:"export {Display} from './display.mjs'; export {home} from './glass-fixture.mjs'; export {translateGlass} from './metal.mjs';"
},bundle:true,format:'iife',globalName:'PanelTest',write:false});
const browser=await chromium.launch({channel:process.env.CHROME?undefined:'chromium',chromiumSandbox:true,
  executablePath:process.env.CHROME||undefined});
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
      const frame=home(color,format,10);
      if(color===0){
        const pixels=new Uint32Array(frame.pixels);
        for(let i=0;i<pixels.length;i++)if(pixels[i]===0xff000000){
          pixels[i]=i%400<150?0xff0030ff:0xffff4010;
        }
      }
      display.show(frame);
      ctx.drawImage(canvas,0,0);
      return [[140,784],[66,784],[194,702],[30,500],[140,739]].map(([x,y])=>[...ctx.getImageData(x,y,1,1).data].slice(0,3));
    };
    const fallback=render('rgba8unorm',0);
    const broken=new Blob([new Uint8Array(4096)]);
    await display.loadMetal(broken,bytes);
    if(canvas.dataset.metalState!=='fallback'||!display.glass)throw Error('Missing library disabled glass');
    const again=render('rgba8unorm',0);
    const source=await translateGlass(input,bytes('metal-worker'),bytes('metal-wasm'),new AbortController().signal);
    let rejected=false;
    try{await display.glass.installMetal(['invalid shader']);}catch{rejected=true;}
    if(!rejected||!display.glass||display.glass.metal)throw Error('Invalid WGSL did not fall back');
    await display.glass.installMetal(source);
    const blue=render(),plates=canvas.dataset.metal,bgra=render('bgra8unorm'),red=render('rgba8unorm',0xdf3214);
    const white=render('rgba8unorm',0xffffff);
    const gradient=render('rgba8unorm',0);
    const profiles=display.glass.metal.functions.map(Boolean);
    const used=canvas.dataset.metalVariants;
    // A changed Metal uniform must change the output in this draw.
    display.device.queue.writeBuffer(display.glass.constants,80,new Uint32Array(6));
    const blackMatrix=render('rgba8unorm',0xffffff);
    display.setGlass(false);
    const off=render();
    display.close();
    return {fallback,again,gradient,white,blackMatrix,profiles,used,blue,bgra,red,off,plates};
  });
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify(result));
  assert.equal(result.plates,'2');
  assert.deepEqual(result.bgra,result.blue);
  for(const i of [1,2,3])assert.deepEqual(result.blue[i],result.off[i]);
  assert.ok(result.blue[0][2]>result.blue[0][0]&&result.red[0][0]>result.red[0][2]);
  assert.ok(result.white[0].every(c=>c>=240));
  assert.deepEqual(result.profiles,[true,true,true,true]);
  assert.equal(result.used,'3');
  assert.deepEqual(result.again,result.fallback);
  assert.notDeepEqual(result.blackMatrix[0],result.white[0]);
  assert.notDeepEqual(result.gradient,result.fallback);
}finally{await browser.close();}
