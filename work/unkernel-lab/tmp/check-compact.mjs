import {chromium} from 'playwright-core';
import {readFileSync} from 'node:fs';
import {stockScreen} from '../../app/metal-home-check.mjs';
let browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
  const page=await browser.newPage();
  for(let name of ['clock','stopwatch','settings','panel','return']){
    const path=name==='clock'?'tmp/visit-1/clock-45s.png':'tmp/next-t/lab-'+name+'.png';
    const encoded=readFileSync(path).toString('base64');
    await page.setContent('<img width="302" height="652" id="screen" src="data:image/png;base64,'+encoded+'">');
    console.log(name,await stockScreen(page,name==='return'?'home':name));
  }
}finally{await browser.close()}
