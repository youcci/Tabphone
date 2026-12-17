import {chromium} from 'playwright-core';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const launcher=spawn('../outputs/Open Tabphone.command',['--serve-test'],{stdio:['ignore','pipe','inherit']});
const lines=createInterface({input:launcher.stdout});
const {value:url}=await lines[Symbol.asyncIterator]().next();
assert.match(url,/^http:\/\/127\.0\.0\.1:[0-9]+\/[\w-]+\/Tabphone\.html$/);
const browser=await chromium.launch({channel:'chrome',headless:false,chromiumSandbox:true,ignoreDefaultArgs:['--enable-automation'],args:['--window-size=1280,920']});
try {
 const page=await browser.newPage({viewport:null});
 await page.goto(url);
 assert.ok(await page.evaluate(()=>crossOriginIsolated));
 const files=['inputs/Image','inputs/rootfs.img','inputs/data.img','checkpoints/NativeDisplay.tps'];
 await page.setInputFiles('#picker',files.map(f=>path.resolve(f)));
 await page.waitForFunction(()=>document.querySelector('#start span').textContent==='Resume');
 assert.equal(await page.inputValue('#cores'),'4');
 await page.click('#start');
 await page.locator('#screen').waitFor({state:'visible',timeout:90000});
 await page.waitForFunction(()=>document.querySelector('#screen').dataset.w==='1170' && document.querySelector('#screen').dataset.h==='2532',undefined,{timeout:90000});
 await page.bringToFront();
 await page.waitForTimeout(1400);
 console.log('Glass',await page.isVisible('#glass-label'),await page.isChecked('#glass'),await page.locator('#screen').getAttribute('data-glass'));
 if(await page.isChecked('#glass')){
   const b=await page.locator('#screen').boundingBox();
   const x=b.x+.862*b.width;
   await page.mouse.move(x,b.y+.005*b.height);
   await page.mouse.down();
   for(let j=1;j<=16;j++){
     await page.mouse.move(x,b.y+(.005+.645*j/16)*b.height);
     await page.waitForTimeout(42);
   }
   await page.mouse.up();
   await page.waitForFunction(()=>{const d=document.querySelector('#screen').dataset;return +d.metal>=4&&d.metalState==='ready'&&+d.materialShapes>=4;},undefined,{timeout:42000}).catch(()=>{});
   await page.waitForTimeout(3500);
   console.log("Material",await page.locator("#screen").evaluate(s=>JSON.stringify({...s.dataset})));
   console.log('Active cells',await page.locator('#screen').getAttribute('data-backdrop'));
 }
 await page.bringToFront();
 await page.locator('#screen').screenshot({path:'metal/ready.png',timeout:10000});
 console.log('READY',await page.title(),await page.locator('#status').innerText(),await page.locator('#format').innerText(),await page.locator('#cores').inputValue(),await page.locator('#time').innerText());
 await page.waitForEvent('close',{timeout:0});
} finally { await browser.close(); }
