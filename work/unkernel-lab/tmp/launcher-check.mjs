import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
  for(const diagnostic of [false,true]){
    process.env.LAB_CLOCK_DIVISOR=diagnostic?'8':'1';
    process.env.LAB_GUEST_VERSION=diagnostic?'0.3.1':'workspace';
    process.env.LAB_SYSTEM_MIB=diagnostic?'3840':'3072';
    const {serve}=await import('../server.mjs?variant='+Number(diagnostic));
    const {server,url}=await serve();
    const page=await browser.newPage();
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    try{
      await page.goto(url);
      await page.setInputFiles('#files',['Image','rootfs.img','data.img'].map(f=>resolve('../inputs',f)));
      assert.equal(await page.inputValue('#mode'),diagnostic?'boot':'compare');
      assert.equal(await page.inputValue('#guest'),process.env.LAB_GUEST_VERSION);
      console.log(await page.innerText('#hint'));
      await page.click('#start');
      if(diagnostic){
        await page.waitForFunction(()=>document.querySelector('#log').textContent.includes('Darwin Bootstrapper Version'),null,{timeout:60000});
        assert.match(await page.innerText('#probe'),/18 QuartzCore/);
        await page.click('#stop');
        await page.waitForFunction(()=>!document.querySelector('#start').disabled);
        assert.equal(await page.innerText('#status'),'Stopped');
      }else{
        await page.waitForFunction(()=>!document.querySelector('#start').disabled,null,{timeout:120000});
        assert.equal(await page.innerText('#status'),'Comparison complete');
        assert.match(await page.innerText('#probe'),/18 matching/);
        await page.screenshot({path:'tmp/compare-last.png',fullPage:true});
      }
      console.log('Passed',process.env.LAB_GUEST_VERSION,await page.innerText('#status'));
      assert.deepEqual(errors,[]);
    }finally{await page.close();server.close();}
  }
}finally{await browser.close();}
