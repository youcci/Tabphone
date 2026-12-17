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
 const files=['inputs/Image','inputs/rootfs.img','inputs/data.img'];
 await page.setInputFiles('#picker',files.map(f=>path.resolve(f)));
 assert.equal(await page.inputValue('#cores'),'4');
 await page.check('#virtual');
 assert.ok(!(await page.isChecked('#compact')));
 await page.bringToFront();
 await page.click('#start');
 console.log('Opened',await page.title(),await page.innerText('#status'));
 // Help with the initial wake only. Hand control over permanently on input.
 await page.evaluate(()=>{
   let started=false,timer,wake=0,lastSwipe=0,swipes=0;
   const stop=()=>clearInterval(timer);
   for(const name of ['pointerdown','keydown','pagehide'])window.addEventListener(name,stop,{capture:true,once:true});
   const start=Date.now();
   timer=setInterval(()=>{
     const now=Date.now();
     const status=document.querySelector('#status').textContent;
     if(!document.querySelector('#start').hidden||now-start>1050000)return stop();
     const log=document.querySelector('#log').textContent;
     started||=log.includes('Darwin Bootstrapper Version');if(!started)return;
     const boot=log.split('Darwin Bootstrapper Version').at(-1);
     if(boot.includes('QuartzCore glass executed: glass_background_sdf_')||
        boot.includes('glass_foreground_sdf_'))return stop();
     if(status==='Display asleep'&&!swipes&&now-wake>66000){
       document.querySelector('[data-key="48"]').click();wake=now;
     }else if(status==='Display connected'&&now-wake>38000&&now-lastSwipe>43000&&
         /QuartzCore glass executed: glass_background_(?!sdf_)\w+/.test(boot)){
       document.querySelector('[data-key="swipe"]').click();lastSwipe=now;
       if(++swipes>=2)stop();
     }
   },2000);
 });
 try{
   await page.waitForFunction(()=>!document.querySelector('#start').hidden||document.querySelector('#log').textContent.includes('Darwin Bootstrapper Version'),null,{timeout:160000});
   console.log('Boot',await page.innerText('#status'),'Glass probe', (await page.innerText('#log')).includes('Metal: QuartzCore glass verified'));
   await page.locator('#screen').waitFor({state:'visible',timeout:145000});
   console.log('Display',await page.innerText('#format'),await page.locator('#screen').getAttribute('data-backend'));
 }catch(e){console.log('Display check',e.message.slice(0,130));}
 if(!page.isClosed())await page.waitForEvent('close',{timeout:0});
}finally{await browser.close();}
