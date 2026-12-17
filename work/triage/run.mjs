import {chromium} from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const [url,folder]=process.argv.slice(2);
const files=['Image','rootfs.img','data.img'].map(f=>path.resolve(folder,f));
const stamps=()=>files.map(f=>fs.statSync(f).mtimeMs),before=stamps();
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
 const page=await browser.newPage({viewport:{width:1380,height:910}});
 const requests=[];
 page.on('pageerror',err=>console.log('Error',err.message.slice(0,160)));
 page.on('request',req=>{if(/^https?:/.test(req.url()))requests.push(req.url());});
 await page.goto(url);await page.setInputFiles('#picker',files);
 await page.click('#virtual'); assert.ok(await page.isChecked('#virtual'));
 assert.equal(await page.inputValue('#cores'),'4');
 await page.click('#start');
 await page.waitForFunction(()=>!document.querySelector('#start').hidden||document.querySelector('#log').textContent.includes('Darwin Bootstrapper Version'),null,{timeout:210000});
 let last=await page.innerText('#log');
 assert.match(last,/Metal: outline coordinates verified/);
 assert.match(last,/Darwin Bootstrapper Version/);
 console.log('Cold launchd. 4 cores, Experimental Metal active.');
 let worker;
 for(const w of page.workers())if(await w.evaluate(()=>!!globalThis.traceBoot))worker=w;
 assert.ok(worker);
 let wake=-100,held=0;
 for(let i=0;i<7200;i++){
   await page.waitForTimeout(2000);
   const next=await page.innerText('#log'),tail=last.slice(-256),pos=next.indexOf(tail);
   const fresh=pos<0?next:next.slice(pos+tail.length);last=next;
   for(const l of fresh.split('\n'))if(/\[GPU\]|guest breakpoint|guest fault|abort_with|panel link|panic|fault|exited|timeout|fatal|denied|timed out|rejected/.test(l))console.log(l.slice(0,226));
   const state=await page.innerText('#status');
   if(!(i%5))console.log(i,state,await worker.evaluate(()=>traceBoot.status()));
   if(await page.isVisible('#start')){console.log('halted',last.slice(-580));break;}
   const hold=await worker.evaluate(()=>traceBoot.waiting?{n:traceBoot.n,...traceBoot.meta}:null);
   if(hold&&held!==hold.n){held=hold.n;console.log('HOLD',JSON.stringify(hold));}
   if(!hold&&state==='Display asleep'&&i-wake>32){await page.click('[data-key="48"]');wake=i;console.log('WAKE');}
   if(!hold&&state==='Display connected'&&i-wake===28)await page.click('[data-key="swipe"]');
   if(!(i%3)||hold&&!(i%5)){
     await page.screenshot({path:'triage/latest.png'});
     if(!(i%15))fs.copyFileSync('triage/latest.png','triage/phase-'+i+'.png');
   }
   if(!fs.existsSync('triage/action'))continue;
   const action=fs.readFileSync('triage/action','utf8').trim();
   fs.renameSync('triage/action','triage/last-action');
   try{
     console.log('command',action);if(action==='end')break;
     if(action==='resume'&&hold)await worker.evaluate(()=>traceBoot.resume(null));
     if(action==='update'&&hold){
       const {outputFiles:[js]}=await build({entryPoints:['app/metal-commands.mjs'],bundle:true,format:'esm',write:false});
       const bytes=fs.readFileSync('metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm').toString('base64');
       await worker.evaluate(async({bytes,js})=>{
         const url=URL.createObjectURL(new Blob([js],{type:'text/javascript'}));
         try{
           const next=(await import(url)).MetalCommands;
           const wasm=(await WebAssembly.instantiate(Uint8Array.fromBase64(bytes))).instance.exports;
           traceBoot.resume({next,wasm});
         }finally{URL.revokeObjectURL(url);}
       },{bytes,js:js.text});
       console.log('Updated browser translator, retrying pending request');
     }
     if(action==='inspect')console.log('INSPECT',JSON.stringify(await worker.evaluate(fs.readFileSync('triage/inspect.js','utf8'))));
     if(action==='home'||action==='swipe'||action==='power')await page.click('[data-key="'+({home:'64',power:'48',swipe:'swipe'})[action]+'"]');
     if(action==='panel'||action==='page'||action==='scroll'){
       const box=await page.locator('#screen').boundingBox();
       const [x,y,xx,yy]=action==='panel'?[0.89,0.008,0.89,0.70]:action==='page'?[0.89,0.65,0.08,0.65]:[0.5,0.76,0.5,0.23];
       await page.mouse.move(box.x+x*box.width,box.y+y*box.height);await page.mouse.down();
       for(let j=1;j<=16;j++){await page.mouse.move(box.x+(x+(xx-x)*j/16)*box.width,box.y+(y+(yy-y)*j/16)*box.height);await page.waitForTimeout(35);}
       await page.mouse.up();
     }
     if(action.startsWith('tap ')){const [,x,y]=action.split(' ').map(Number);const box=await page.locator('#screen').boundingBox();await page.mouse.click(box.x+x*box.width,box.y+y*box.height);}
   }catch(e){console.log('action error',e.message.slice(0,300));}
 }
 await page.click('#stop',{timeout:2000}).catch(()=>{});
 assert.deepEqual(stamps(),before);assert.deepEqual(requests,[url]);console.log('Inputs unchanged, only initial request.');
}finally{await browser.close();}
