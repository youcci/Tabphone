// SPDX-License-Identifier: AGPL-3.0-only
import {serve,bundle} from './server.mjs';
import {staticOrigin} from './static-test.mjs';
import {chromium} from 'playwright-core';
import {resolve} from 'node:path';
import {mkdirSync,writeFileSync,statSync} from 'node:fs';
import {gridState} from './grid-check.mjs';
import {stockScreen} from '../app/metal-home-check.mjs';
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
 async function install(){
   const message=async()=>await p.textContent('#ipaStatus');
   await p.setInputFiles('#ipaFile',{name:'no.ipa',buffer:Buffer.alloc(125),mimeType:'application/octet-stream'});
   await done();console.log(await message());
   assert.match(await message(),/archive/);
   const sample=resolve('tmp/TabphoneHello.ipa');
   const picker=p.waitForEvent('filechooser');await p.click('#installIPA');await (await picker).setFiles(sample);
   let last='',seen=0;
   const deadline=Date.now()+930000;
   while(Date.now()<deadline){
     const busy=await p.evaluate(()=>[document.querySelector('#installIPA').disabled,document.querySelector('#snapshot').disabled]);
     if(!busy[0])break;
     assert(busy[1]);
     const msg=await message();
     if(msg!==last)console.log(since(),msg);
     if(since()-seen>15){
       seen=since();
       const tail=(await p.textContent('#log')).split('\n').filter(s=>/^\[(VM|Panel)\]|^[ ]*\d+[.]\d+ +\d+ +\w+/.test(s)).slice(-8);
       console.log('Progress',seen,tail.map(s=>s.trim()).join(' ').slice(-300));
     }
     last=msg;
     await p.waitForTimeout(280);
   }
   console.log('Result',since(),await message());await snap('install');
   assert.match(await message(),/installed for this session/);
   assert.equal(await p.locator('#installedApps button').count(),1);
 }
 const early=process.argv.includes('--early');
 if(early){await done();await install();}
 let swiped=0,recent=-15,home=false,nextWake=0,glassAt;
 const bootLimit=since()+330;
 while(since()<bootLimit){
   await p.waitForTimeout(1400);
   const {status,d}=await stats();
   if(since()-recent>12){
     console.log(since(),status,d.frames,d.liveGlass,d.power);recent=since();
     if(d.frames)await snap('startup');
   }
   if(status==='Run failed'||d.gpuError)throw Error('Boot failed');
   if(!early&&!d.frames&&since()>105)throw Error('No first frame after startup');
   if(d.power==='off'&&since()>=nextWake&&await p.isEnabled('[data-key="48"]')){
     await p.click('[data-key="48"]'); nextWake=since()+12;
   }
   if(!d.frames||!d.liveGlass||d.power==='off')continue;
   glassAt??=since();
   const grid=await gridState(p);
   if(grid.icons||await stockScreen(p,'home')){home=true;break;}
   if((!swiped||since()-swiped>35)&&(grid.locked||await stockScreen(p,'lock')||(!swiped&&since()-glassAt>60))){
     console.log('unlock',since());await p.click('#swipe');swiped=since();
   }
 }
 assert(home,'Did not reach Home');console.log('Home',since());await snap('home');
 if(!early)await install();
 // Allow SpringBoard to finish adding the icon to the second page.
 await p.waitForTimeout(18000);
 await snap('icons');
 if((await stats()).d.power==='off'){
   await p.click('[data-key="48"]');
   await p.waitForTimeout(1400);
 }
 await p.click('#installedApps button');await done();
 console.log('Open',since(),await p.textContent('#ipaStatus'));
 const wait=Date.now(),frame=p.locator('#screen');
 let visible=false,tapped=false;
 while(Date.now()-wait<120000){
   await p.waitForTimeout(1500);
   const image=await frame.screenshot();
   visible=await helloScreen(p,image);
   if(visible)break;
   // Only tap the sample location on a fresh fixture with its grid visible.
   if(!tapped&&Date.now()-wait>30000){
     const secondPage=await p.evaluate(async bytes=>{
       const bitmap=await createImageBitmap(new Blob([Uint8Array.fromBase64(bytes)],{type:'image/png'}));
       const ctx=new OffscreenCanvas(100,200).getContext('2d');ctx.drawImage(bitmap,0,0,100,200);bitmap.close();
       const [r,g,b]=ctx.getImageData(85,116,1,1).data;
       const [x,y,z]=ctx.getImageData(11,26,1,1).data;
       return Math.min(r,g,b)>185&&z>x+50&&z>y;
     },image.toString('base64'));
     if(secondPage){
       const rect=await frame.boundingBox();
       await snap('before-icon');
       await frame.click({position:{x:rect.width*.845,y:rect.height*.58}});
       tapped=true;
       console.log('Tapped Hello icon',since());
     }
   }
 }
 console.log('Visible',visible,since());await snap('opened');
 assert(visible);
 const box=await frame.boundingBox();
 await frame.click({position:{x:box.width/2,y:box.height*.605}});
 let tappedLabel=false;
 for(let attempt=0;attempt<20&&!tappedLabel;attempt++){
   await p.waitForTimeout(1000);
   tappedLabel=await helloScreen(p,await frame.screenshot(),true);
 }
 await snap('tap');assert(tappedLabel,'Label did not change after tapping Say hello');
 assert.deepEqual(errors,[]);assert.deepEqual(before,stamp());
 console.log('Verified local-only requests',requests.length,'and unchanged disk metadata');
 await p.click('#stop');await p.waitForFunction(()=>!document.querySelector('#start').disabled);
 assert.equal(await p.locator('#installedApps button').count(),0);
 assert(await p.locator('#installIPA').isDisabled());console.log('Stopped and cleared.');
}catch(e){console.error(String(e).slice(0,272));console.log(await stats());await snap('failure');process.exitCode=1;}
finally{
  if(!p.isClosed())writeFileSync(resolve(capture,'guest.log'),await p.textContent('#log').catch(()=>''));
  await b.close();source.server.close();
}
// Check the background, button, and change in the title's width. Guest
// color conversion can shift individual RGB values between renderers.
export async function helloScreen(p,image,after=false){
  return p.evaluate(async ([bytes,after])=>{
    const bitmap=await createImageBitmap(new Blob([Uint8Array.fromBase64(bytes)],{type:'image/png'}));
    const ctx=new OffscreenCanvas(300,650).getContext('2d');ctx.drawImage(bitmap,0,0,300,650);bitmap.close();
    const data=ctx.getImageData(0,0,300,650).data;
    let blue=0,mint=0,white=0,left=300,right=0;
    for(let i=0;i<data.length;i+=4){
      const x=(i/4)%300,y=Math.floor(i/1200);
      const r=data[i],g=data[i+1],b=data[i+2];
      if(r<65&&g>45&&b>85&&b<145&&b>g+18&&g>r+15)blue++;
      if(y>356&&y<417&&x>55&&x<245&&r<191&&g>202&&b>185)mint++;
      if(y>263&&y<307&&Math.min(r,g,b)>190){
        white++;
        left=Math.min(x,left);right=Math.max(x,right);
      }
    }
    const width=right-left+1;
    return blue>145000&&mint>2400&&white>510&&(after?width>=172:width>140&&width<172);
  },[image.toString('base64'),after]);
}
