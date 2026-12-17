import {chromium} from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {stockScreen,dragScreen} from '../../app/metal-home-check.mjs';
const out=path.dirname(process.argv[1])+'/';
const steps=[['home','home',[0.615,0.466]],['clock','clock',[0.602,0.932]],['stopwatch','stopwatch','home'],['home','back','panel'],['panel','panel',[0.56,0.85]],['home','dismiss',[0.615,0.697]],['settings','settings','panel'],['panel','overlay']];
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
 const t0=Date.now();let t=t0,k=0;
 await page.click('#start');
 await page.waitForFunction(()=>!document.querySelector('#start').hidden||document.querySelector('#log').textContent.includes('Darwin Bootstrapper Version'),null,{timeout:210000});
 let last=await page.innerText('#log');
 assert.match(last,/Metal: outline coordinates verified/);
 assert.match(last,/Darwin Bootstrapper Version/);
 console.log((Date.now()-t0)/1000,'Cold launchd. 4 cores, Experimental Metal active.');
 let wake=-100,held=0;
 for(let i=0;i<7200;i++){
   await page.waitForTimeout(k?750:2000);
   const next=await page.innerText('#log'),tail=last.slice(-256),pos=next.indexOf(tail);
   const fresh=pos<0?next:next.slice(pos+tail.length);last=next;
   for(const l of fresh.split('\n'))if(/\[GPU\]|guest breakpoint|guest fault|abort_with|panel link|panic/.test(l))console.log(l.slice(0,226));
   const state=await page.innerText('#status');
   if(!(i%5))console.log(i,state,(Date.now()-t0)/1000);
   if(await page.isVisible('#start')){console.log('halted',last.slice(-580));break;}
   const hold=false;
   if(!hold&&state==='Display asleep'&&i-wake>32){await page.click('[data-key="48"]');wake=i;console.log('WAKE');}
   if(!hold&&state==='Display connected'&&i-wake>=20&&i-wake<48&&(i-wake-20)%20===0&&!k)await page.click('[data-key="swipe"]');
   if(i%3===0)await page.screenshot({path:out+'latest.png'});
   if(state==='Display connected'&&await stockScreen(page,steps[k][0])){
     console.log('FOUND',steps[k][1],(Date.now()-t)/1000,'total',(Date.now()-t0)/1000);
     await page.screenshot({path:out+steps[k][1]+'.png'});
     const a=steps[k][2]; k++;
     if(!a)break;
     await page.waitForTimeout(5000);
     t=Date.now();console.log('START',a);
     if(a==='home')await page.click('[data-key="64"]');
     else if(a==='panel')await dragScreen(page,[0.89,0.008],[0.89,0.70]);
     else{
       const b=await page.locator('#screen').boundingBox();
       await page.mouse.click(b.x+a[0]*b.width,b.y+a[1]*b.height);
     }
   }
   if(Date.now()-t>(k===0?1050000:110000))throw Error('timeout '+steps[k][1]);
 }
 await page.click('#stop',{timeout:2000}).catch(()=>{});
 assert.deepEqual(stamps(),before);assert.deepEqual(requests,[url]);console.log('Inputs unchanged, only initial request.');
}finally{await browser.close();}
