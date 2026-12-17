import {chromium} from 'playwright-core';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const browser=await chromium.launch();
const p=await browser.newPage({viewport:{width:1376,height:882}});
p.on('pageerror',console.error);
p.on('crash',()=>console.error('Chromium crashed'));
p.on('console',e=>console.log(e.text().slice(0,240)));
let remote=0;
p.on('request',r=>{if(/^https?:/.test(r.url()))remote++});
const app=path.resolve(process.env.PAGE||'Tabphone.html');
await p.goto(pathToFileURL(app).href);
const get=sel=>p.locator(sel).innerText();
const shot=async label=>p.screenshot({path:label+'.png',fullPage:true});
const choose=async(files)=>p.setInputFiles('#picker',files.map(f=>path.resolve('inputs',f)));
await shot('desk');
await p.setViewportSize({width:385,height:810});
await shot('mobile');
await p.setViewportSize({width:1376,height:882});
await p.locator('#info').click();
await p.locator('#close').click();
await choose(['data.img']);
assert.equal(await p.locator('#start').isEnabled(),false);
await choose(['Image','rootfs.img']);
await p.click('#tools'); await p.click('#start');
await p.waitForTimeout(1400);await p.click('#pause');
await p.waitForTimeout(500);assert.equal(await get('#status'),'Paused');await p.click('#pause');
await p.waitForFunction(()=>!document.getElementById('start').hidden,{},{timeout:65000});
console.log(await get('#status'),(await get('#log')).slice(-450));
await shot('tools-screen');
assert.match(await get('#log'), /WEB-DF=0/);assert.match(await get('#log'), /WEB-EXIT=0/);
await p.click('#os');await p.click('#start');
let old='',last='';
for(let step=0;step<3000;step++){
  await p.waitForTimeout(1000);
  const title=await get('#status');
  if(title!==old||step%10===0){
    fs.writeFileSync("final-console.log",await get("#log"));console.log(new Date().toISOString(),title,await get('#time'),await get('#reads'),await get('#speed'),(await get('#log')).slice(-230));
    if(title!==old||step%60===0)await shot('final-screen');
    old=title;
  }
  if(await p.locator('#screen').isVisible()){
    const mark=await p.locator('#screen').evaluate(c=>c.toDataURL('image/jpeg',.4).length);
    if(last!==mark) {await shot('final-frame');last=mark;}
  }
  if(await p.locator('#start').isVisible()||fs.existsSync('halt-final'))break;
}
console.log('requests over HTTP',remote);
await browser.close();
