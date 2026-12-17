import {chromium} from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
const browser=await chromium.launch({headless:false,chromiumSandbox:true,ignoreDefaultArgs:['--enable-automation'],args:['--window-size=1280,860']});
const page=await browser.newPage({viewport:null});
const site=pathToFileURL(path.resolve('../outputs/Tabphone.html')).href;
const original=['Image','rootfs.img','data.img'].map(name=>path.resolve('inputs',name));
let requests=0;
page.on('request',req=>{if(/^https?:/.test(req.url())) requests++;});
try {
  await page.goto(site);
  await page.setInputFiles('#picker',original);
  await page.check('#compact');
  await page.click('#start');
  console.log(new Date(), await page.title(),await page.locator('#status').innerText());
  let last=0;
  let sample=async()=>{
    if(page.isClosed()||page.url()!==site||fs.existsSync('end-checks'))return false;
    const result=await page.evaluate(()=>{
      const val=id=>document.getElementById(id).innerText;
      const c=document.getElementById('screen');
      return {metrics:['status','time','speed','reads','writes','format'].map(val).join(' · '),
        lines:val('log').split('\n').filter(l=>/^\[vm\]|^ikernel: |panic - |\[ +[0-9.]+\] Out of memory|^(ps:|xargs:)|command not found|^sh:|^WEB-EXIT/.test(l)).slice(-45).join('\n'),
        frame:c.hidden?0:c.toDataURL('image/jpeg',.4).length};
    });
    fs.writeFileSync('revised-console.log',result.lines+'\n');
    console.log(new Date().toISOString(),result.metrics,result.frame,requests);
    if(result.frame&&result.frame!==last){
      await page.screenshot({path:'revised-frame.png',fullPage:true});
      last=result.frame;
    }
    return true;
  };
  for(let i=0;i<270&&!page.isClosed();i++){
    if(!await sample().catch(()=>false))break;
    await new Promise(resolve=>setTimeout(resolve,10000));
  }
  console.log('Finished sampling.');
  if(!page.isClosed()) await page.waitForEvent('close',{timeout:0});
} finally { await browser.close(); }
