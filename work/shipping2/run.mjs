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
 let wake=-100,held=0;
 for(let i=0;i<7200;i++){
   await page.waitForTimeout(2000);
   const next=await page.innerText('#log'),tail=last.slice(-256),pos=next.indexOf(tail);
   const fresh=pos<0?next:next.slice(pos+tail.length);last=next;
   for(const l of fresh.split('\n'))if(/\[GPU\]|guest breakpoint|guest fault|abort_with|panel link|panic/.test(l))console.log(l.slice(0,226));
   const state=await page.innerText('#status');
   if(!(i%5))console.log(i,state);
   if(await page.isVisible('#start')){console.log('halted',last.slice(-580));break;}
   const hold=false;
   if(!hold&&state==='Display asleep'&&i-wake>32){await page.click('[data-key="48"]');wake=i;console.log('WAKE');}
   if(!hold&&state==='Display connected'&&i-wake===27)await page.click('[data-key="swipe"]');
   if(!(i%3)||hold&&!(i%5)){
     await page.screenshot({path:'shipping2/latest.png'});
     if(!(i%15))fs.copyFileSync('shipping2/latest.png','shipping2/phase-'+i+'.png');
   }
   if(!fs.existsSync('shipping2/action'))continue;
   const action=fs.readFileSync('shipping2/action','utf8').trim();
   fs.renameSync('shipping2/action','shipping2/last-action');
   try{
     console.log("action",action);if(action==="end")break;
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
