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
await page.setInputFiles('#picker',save&&save!=='-'?[...originals,path.resolve(save)]:originals);
if(!save||save==='-')await page.locator('#compact').setChecked(mode==='compact');
else await page.waitForFunction(()=>document.querySelector('#start span').textContent==='Resume');
await page.click('#start');
const screen=page.locator('#screen');

try{
  await screen.waitFor({state:'visible',timeout:65000});
  await page.waitForTimeout(6000);
  log('display',await page.innerText('#format'));
  await screen.screenshot({path:'geometry/before.png'});
  const b=await screen.boundingBox();
  for(const [i,[start,end,y,ms]] of [[.95,.024,.32,1250],[.93,.035,.79,1100],[.858,.05,.535,1300]].entries()){
    const yy=b.y+b.height*y;
    await page.mouse.move(b.x+start*b.width,yy);
    await page.mouse.down();
    for(let j=1;j<=16;j++){
      await page.mouse.move(b.x+(start+(end-start)*j/16)*b.width,yy);
      await page.waitForTimeout(ms/16);
    }
    await page.mouse.up();
    await page.waitForTimeout(11000);
    await screen.screenshot({path:'geometry/test-page'+i+'.png'});
    log('page',i,'captured');
    if(fs.existsSync('geometry/page-confirmed'))break;
    await page.waitForTimeout(9000);
    if(fs.existsSync('geometry/page-confirmed'))break;
  }
}finally{await browser.close();}
assert.deepEqual(before,stamps());
assert.deepEqual(requests,[url]);
log('closed, unchanged disks, one local request');
