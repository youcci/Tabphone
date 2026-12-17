// SPDX-License-Identifier: AGPL-3.0-only
// Run the exported files alone on a static origin under a path prefix.
import {chromium} from 'playwright-core';
import {existsSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {staticOrigin} from './static-test.mjs';
import {connectSources} from './public-data.mjs';
const {server,url,requests}=await staticOrigin(process.argv[2]);
let browser;
try{
  const args=process.env.LAB_BROWSER?{executablePath:resolve(process.env.LAB_BROWSER)}:{channel:'chromium'};
  browser=await chromium.launch({...args,chromiumSandbox:true,timeout:140000});
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',req=>{if(req.method()!=='GET'||!req.url().startsWith(url))errors.push(req.method()+' '+req.url());});
  const response=await page.goto(url,{timeout:90000});
  const policy=await response.headerValue('content-security-policy');
  assert(policy.split(';').map(s=>s.trim()).includes("connect-src 'self' "+connectSources));
  const caps=await page.evaluate(async()=>{
    const gpu=await navigator.gpu?.requestAdapter();
    return {shared:crossOriginIsolated,hardware:!!gpu&&!gpu.info?.isFallbackAdapter,astc:gpu?.features.has('texture-compression-astc'),jspi:typeof WebAssembly.Suspending};
  });
  const session=await browser.newBrowserCDPSession();
  console.log({browser:browser.version(),caps,renderers:(await session.send('SystemInfo.getProcessInfo')).processInfo.filter(p=>p.type==='renderer').map(p=>p.id)});
  const disks=['rootfs.img','data.img'].map(name=>resolve('../inputs',name));
  const stats=()=>disks.map(name=>{const f=statSync(name);return [f.size,f.mtimeMs];});
  const before=stats();
  const visitor=await page.locator('body[data-visitor]').count();
  if(visitor){
    assert.ok(await page.isHidden('#mode')&&await page.isHidden('#guest'));
    for(const name of ['foundation','vetro','ikernel','ikernel-alt','client.js'])
      assert.ok(!existsSync(resolve(process.argv[2],name)),'Unexpected extra asset '+name);
    if(process.env.LAB_LANDING)await page.screenshot({path:resolve(process.env.LAB_LANDING)});
    await page.setInputFiles('#files',disks.slice(0,1));
    assert.ok(await page.isDisabled('#start'));
    assert.match(await page.innerText('#names'),/data\.img/);
    await page.setInputFiles('#files',disks.slice(1));
    assert.ok(await page.isEnabled('#start'));
    await page.setInputFiles('#files',disks.slice(0,1));
    assert.ok(await page.isDisabled('#start'));
    await page.setInputFiles('#files',{name:'data.img',mimeType:'application/octet-stream',buffer:Buffer.alloc(0)});
    assert.ok(await page.isDisabled('#start'));
  }
  await page.setInputFiles('#files',disks);
  assert.equal(await page.inputValue('#mode'),'boot');
  assert(await page.isVisible('#publicData'));
  assert(!await page.isChecked('#publicData'));
  if(!visitor){
    await page.selectOption('#mode','compare');
    assert(await page.isHidden('#publicData'));
    assert(await page.isDisabled('#start'));
    await page.selectOption('#mode','boot');
  }
  assert.ok(await page.isEnabled('#start'));
  await page.click('#start');
  assert(await page.isDisabled('#publicData'));
  const poll=setInterval(async()=>{
    try{console.log(await page.innerText('#status'),(await page.textContent('#log')).trim().split('\n').at(-1)?.slice(0,128));}catch{}
  },10000);
  poll.unref();
  try{
    await page.waitForFunction(()=>document.querySelector('#screen').dataset.checkpoint==='running'||document.querySelector('#status').textContent==='Run failed',null,{timeout:220000});
    assert.match(await page.innerText('#probe'),/18 QuartzCore glass checks passed/);
    assert.equal(await page.getAttribute('#screen','data-checkpoint'),'running');
    assert.ok(requests.includes('web-cpu-entry.js'));
    if(existsSync(resolve(process.argv[2],'unkernel-system'))){
      assert.ok(requests.includes('unkernel-system'),'Expected the rebuilt SMP engine');
      assert.ok(!requests.includes('unkernel'),'Unexpected fallback to the original bundle');
    }
    assert.deepEqual(errors,[]);
    console.log('Panel opened and 18 guest glass readbacks verified',requests);
  }catch(e){console.error((await page.textContent('#log')).slice(-800));throw e;}
  clearInterval(poll);
  await page.click('#stop');
  await page.waitForFunction(()=>document.querySelector('#status').textContent==='Stopped');
  assert(await page.isEnabled('#publicData'));
  assert(!await page.isChecked('#publicData'));
  assert.deepEqual(stats(),before);
  console.log('No external requests or modified inputs.');
}finally{await browser?.close();server.close();}
