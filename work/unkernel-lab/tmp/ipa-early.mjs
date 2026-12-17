// SPDX-License-Identifier: AGPL-3.0-only
import {serve,bundle} from '../server.mjs';
import {staticOrigin} from '../static-test.mjs';
import {chromium} from 'playwright-core';
import {resolve} from 'node:path';
import {mkdirSync,writeFileSync,statSync} from 'node:fs';
import {gridState} from '../grid-check.mjs';
import {stockScreen} from '../../app/metal-home-check.mjs';
import assert from 'node:assert/strict';
// Run after bash build-hello.sh. Keep these screenshots and guest logs private.
const capture=process.argv[2];
if(!capture||!statSync('tmp/TabphoneHello.ipa').isFile())throw Error('Supply a fresh capture directory and build Hello first.');
mkdirSync(capture);
const source=process.env.LAB_STATIC?await staticOrigin(process.env.LAB_STATIC,(await bundle()).assets):await serve();
const b=await chromium.launch({channel:'chromium',chromiumSandbox:true});
const p=await b.newPage({viewport:{width:1290,height:940}});
const files=['rootfs.img','data.img'].map(f=>resolve('../inputs',f));
const stamp=()=>files.map(f=>[statSync(f).size,statSync(f).mtimeMs]);
const before=stamp(),errors=[],requests=[];
p.on('pageerror',e=>{errors.push(e.message);console.log(e.message.slice(0,200))});
p.on('request',r=>{if(r.method()!=='GET'||!r.url().startsWith(source.url))errors.push('unexpected request');requests.push(r.method())});
const t=Date.now(),since=()=>Math.round((Date.now()-t)/1000);
const snap=async n=>p.screenshot({path:resolve(capture,n+'.png'),fullPage:true});
const stats=async()=>p.evaluate(()=>({status:document.querySelector('#status').textContent,ipa:document.querySelector('#ipaStatus').textContent,d:{...document.querySelector('#screen').dataset}}));
const done=async()=>p.waitForFunction(()=>!document.querySelector('#installIPA').disabled,null,{timeout:210000});
try{
 await p.goto(source.url);
 assert(await p.locator('#installIPA').isDisabled());
 await p.setInputFiles('#files',files);
 if(await p.inputValue('#mode')!=='boot')await p.selectOption('#mode','boot');
 await p.click('#start');
 await done(); console.log("Connected",since());
 const message=async()=>await p.textContent('#ipaStatus');
 await p.setInputFiles('#ipaFile',{name:'no.ipa',buffer:Buffer.alloc(125),mimeType:'application/octet-stream'});
 await done();console.log(await message());
 assert.match(await message(),/archive/);
 const sample=resolve('tmp/TabphoneHello.ipa');
 const picker=p.waitForEvent('filechooser');await p.click('#installIPA');await (await picker).setFiles(sample);
 let last='';
 while(since()<250&&await p.locator('#installIPA').isDisabled()){
   const msg=await message();
   if(msg!==last)console.log(since(),msg);
   last=msg;
   assert(await p.locator('#snapshot').isDisabled());
   await p.waitForTimeout(280);
 }
 console.log('Result',since(),await message());await snap('install');
 assert.match(await message(),/installed for this session/);
 assert.equal(await p.locator('#installedApps button').count(),1);
 let swiped=0,recent=-15,home=false,nextWake=0;
 while(since()<265){
   await p.waitForTimeout(1400);
   const {status,d}=await stats();
   if(since()-recent>12){console.log(since(),status,d.frames,d.liveGlass,d.power);recent=since();}
   if(status==='Run failed'||d.gpuError)throw Error('Boot failed');
   if(d.power==='off'&&since()>=nextWake&&await p.isEnabled('[data-key="48"]')){
     await p.click('[data-key="48"]'); nextWake=since()+12;
   }
   if(!d.frames||!d.liveGlass||d.power==='off')continue;
   const grid=await gridState(p);
   if(grid.icons&&grid.wallpaper||await stockScreen(p,'home')){home=true;break;}
   if((!swiped||since()-swiped>35)&&(grid.locked||await stockScreen(p,'lock'))){console.log('unlock',since());await p.click('#swipe');swiped=since();}
 }
 assert(home,'Did not reach Home');console.log('Home',since());await snap('home');
 await p.click('#installedApps button');await done();
 console.log('Open',since(),await message());
 const wait=Date.now(),frame=p.locator('#screen');
 let visible=false;
 while(Date.now()-wait<93000){
   await p.waitForTimeout(1500);
   const image=await frame.screenshot();
   visible=await p.evaluate(async bytes=>{
     const bitmap=await createImageBitmap(new Blob([Uint8Array.fromBase64(bytes)],{type:'image/png'}));
     const ctx=new OffscreenCanvas(48,100).getContext('2d');ctx.drawImage(bitmap,0,0,48,100);bitmap.close();
     const pixels=ctx.getImageData(0,0,48,100).data;let count=0;
     for(let i=0;i<pixels.length;i+=4)if(Math.abs(pixels[i]-20)<7&&Math.abs(pixels[i+1]-65)<7&&Math.abs(pixels[i+2]-104)<7)count++;
     return count>2350;
   },image.toString('base64'));
   if(visible)break;
 }
 console.log('Visible',visible,since());await snap('opened');
 assert(visible);
 await frame.click({position:{x:(await frame.boundingBox()).width/2,y:(await frame.boundingBox()).height*.61}});
 await p.waitForTimeout(4800);await snap('tap');
 assert.deepEqual(errors,[]);assert.deepEqual(before,stamp());
 console.log('Verified local-only requests',requests.length,'and unchanged disk metadata');
 await p.click('#stop');await p.waitForFunction(()=>!document.querySelector('#start').disabled);
 assert.equal(await p.locator('#installedApps button').count(),0);
 assert(await p.locator('#installIPA').isDisabled());console.log('Stopped and cleared.');
}catch(e){console.error(String(e).slice(0,272));console.log(await stats());await snap('failure');process.exitCode=1;}
finally{writeFileSync(resolve(capture,'guest.log'),await p.textContent('#log'));await b.close();source.server.close();}
