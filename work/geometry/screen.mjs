import {chromium} from 'playwright-core';
import path from 'node:path';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
process.umask(0o077);
const [tag,save,mode]=process.argv.slice(2);
const start=Date.now();
const log=(...a)=>console.log(Math.round((Date.now()-start)/1000),...a);
const launcher=spawn('./Open Tabphone.command',['--serve-test'],{stdio:['ignore','pipe','inherit']});
const lines=createInterface({input:launcher.stdout});
const {value:url}=await lines[Symbol.asyncIterator]().next();
assert.match(url,/^http:\/\/127\.0\.0\.1:[0-9]+\/[\w-]+\/Tabphone\.html$/);
const browser=await chromium.launch({headless:true,channel:'chromium',chromiumSandbox:true});
const originals=['inputs/Image','inputs/rootfs.img','inputs/data.img'].map(f=>path.resolve(f));
const stamps=()=>originals.map(x=>fs.statSync(x).mtimeMs);
const before=stamps(),requests=[];
const page=await browser.newPage({viewport:{width:1450,height:1150},deviceScaleFactor:1});
page.on('pageerror',err=>log('page error',err.message));
page.on('request',req=>{if(/^https?:/.test(req.url()))requests.push(req.url());});
await page.goto(url);
assert.ok(await page.evaluate(()=>crossOriginIsolated));
await page.setInputFiles('#picker',save&&save!=='-'?[...originals,path.resolve(save)]:originals);
if(!save||save==='-')await page.locator('#compact').setChecked(mode==='compact');
else await page.waitForFunction(()=>document.querySelector('#start span').textContent==='Resume');
await page.click('#start');
const screen=page.locator('#screen');
const info=async()=>log(await page.evaluate(()=>['status','format','time','speed','writes'].map(k=>document.getElementById(k).innerText).concat(document.querySelector('[data-key="48"]').innerText,document.querySelector('#screen').dataset.swap,document.querySelector('#log').innerText.split('\n').filter(l=>l.trim()).at(-1)?.slice(0,98)).join(' · ')));
const timer=setInterval(()=>info().catch(()=>{}),30000);
const reader=createInterface({input:process.stdin,terminal:false});
log('started',tag);
for await(const line of reader){
 try{
  const [cmd,arg,y,end,ms]=line.split(' ');
  if(cmd==='quit')break;
  if(cmd==='capture'||cmd==='full'){
   const name='geometry/'+tag+'-'+(arg||'now')+'.png';
   if(cmd==='full')await page.screenshot({path:name});else await screen.screenshot({path:name,timeout:4000});
   log(name);
  }
  if(cmd==='pause')await page.click('#pause');
  if(cmd==='power'||cmd==='swipe'||cmd==='home')await page.click('[data-key="'+({power:'48',swipe:'swipe',home:'64'})[cmd]+'"]',{timeout:5000});
  if(cmd==='save'){
   assert.ok(/^[A-Za-z0-9_-]+$/.test(arg));
   const file=path.resolve('checkpoints',arg+'.tps');
   assert(!fs.existsSync(file));
   const [download]=await Promise.all([page.waitForEvent('download',{timeout:180000}),page.click('#snapshot',{timeout:5000})]);
   await download.saveAs(file);
   await download.delete();
   log('Saved',arg,fs.statSync(file).size);
  }
  if(cmd==='log')log((await page.locator('#log').innerText()).split('\n').slice(-14).join('\n'));
  if(cmd==='tap'||cmd==='drag'){
   const b=await screen.boundingBox();
   const x0=b.x+arg*b.width,yy=b.y+y*b.height;
   if(cmd==='tap')await page.mouse.click(x0,yy,{delay:75});
   else{
    await page.mouse.move(x0,yy);await page.mouse.down();
    for(let i=1;i<=16;i++){await page.mouse.move(x0+(end-arg)*b.width*i/16,yy);await page.waitForTimeout((Number(ms)||320)/16);}
    await page.mouse.up();
   }
  }
  await info();
 }catch(e){log('error',e.message.slice(0,170));}
}
clearInterval(timer);
await browser.close();
assert.deepEqual(before,stamps());
assert.deepEqual(requests,[url]);
log('closed, unchanged disks, one local request');
