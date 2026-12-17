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
const page=await browser.newPage({viewport:{width:1380,height:884},deviceScaleFactor:2});
page.on('pageerror',err=>log('page error',err.message));
page.on('request',req=>{if(/^https?:/.test(req.url()))requests.push(req.url());});
await page.goto(url);
assert.ok(await page.evaluate(()=>crossOriginIsolated));
await page.evaluate(()=>{
  window.Worker=class extends Worker{
    constructor(...args){super(...args);
      this.addEventListener('message',({data})=>{
        if(data.type==='frame' && data.pixels){
          const {format,stride,w,h,pixels,command}=data;
          window.guestFrame={format,stride,w,h,command,pixels};
        }
      });
    }
  }
});
await page.setInputFiles('#picker',save&&save!=='-'?[...originals,path.resolve(save)]:originals);
if(!save||save==='-')await page.locator('#compact').setChecked(mode==='compact');
else await page.waitForFunction(()=>document.querySelector('#start span').textContent==='Resume');
await page.click('#start');
const screen=page.locator('#screen');

async function shot(name){
  const first=await page.evaluate(()=>{
    const {pixels,...meta}=window.guestFrame;
    window.snapshot=new Uint8Array(pixels.slice(0));
    return {...meta,size:snapshot.length};
  });
  const dir='lens/'+tag+'-'+name;
  log(name,JSON.stringify(first));
  fs.writeFileSync(dir+'.json',JSON.stringify(first));
  const file=fs.openSync(dir+'.bin','w');
  for(let i=0;i<first.size;i+=2**20){
    const data=await page.evaluate(off=>snapshot.subarray(off,off+2**20).toBase64(),i);
    fs.writeSync(file,Buffer.from(data,'base64'));
  }
  fs.closeSync(file);
  await screen.screenshot({path:dir+'.png'});
}
try{
  await screen.waitFor({state:'visible',timeout:65000});
  await page.waitForTimeout(3600);
  log('display',await page.innerText('#format'));
  await shot('home');
  const b=await screen.boundingBox();
  await page.mouse.click(b.x+.61*b.width,b.y+(save.includes('Native')?.46:.416)*b.height,{delay:70});
  await page.waitForTimeout(17200);
  await shot('clock');
  await page.click('[data-key="swipe"]');
  await page.waitForTimeout(14000);
  const yy=b.y+.32*b.height;
  await page.mouse.move(b.x+.95*b.width,yy);
  await page.mouse.down();
  for(let j=1;j<=16;j++){
    await page.mouse.move(b.x+(.95-.926*j/16)*b.width,yy);
    await page.waitForTimeout(1250/16);
  }
  await page.mouse.up();
  await page.waitForTimeout(13500);
  await shot('second');
}finally{await browser.close();}
assert.deepEqual(before,stamps());
assert.deepEqual(requests,[url]);
log('closed, unchanged disks, one local request');
