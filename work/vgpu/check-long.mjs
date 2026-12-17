// Real guest Metal integration test, using a local iOS image and no checkpoint.
import {chromium} from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const [html,folder]=process.argv.slice(2);
const url=html.startsWith('http://127.0.0.1:')?html:pathToFileURL(path.resolve(html)).href;
const files=['Image','rootfs.img','data.img'].map(f=>path.resolve(folder,f));
const stamps=()=>files.map(f=>fs.statSync(f).mtimeMs),before=stamps();
const browser=await chromium.launch({channel:process.env.CHROME?undefined:'chromium',
  executablePath:process.env.CHROME||undefined,chromiumSandbox:true});
try{
  const page=await browser.newPage({viewport:{width:1380,height:910}});
  const errors=[],requests=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',req=>{if(/^https?:/.test(req.url()))requests.push(req.url());});
  await page.goto(url);
  await page.setInputFiles('#picker',files);
  const system=process.env.METAL_BOOT==='1';
  await page.click(system?'#virtual':'#metal');
  await page.click('#start');
  try{
    await page.waitForFunction(()=>document.querySelector('#start').hidden===false||
      document.querySelector('#log').textContent.includes('Darwin Bootstrapper Version'),null,{timeout:160000});
    const log=await page.innerText('#log');
    for(const text of ['RgfxMetalDevice','Metal queue opened','WebGPU completed 7 Metal ops',
      'Metal: shared event handle verified',
      'Metal: blit verified','Translated guest vertex and fragment pair','glass_background_minimal_lpf',
      'glass_background_r_lpf','glass_background_c_lpf','glass_background_cr_lpf','Metal: IOSurface and shared events verified',
      'std_vert1_lph + luma_boost_lph','Metal: framebuffer fetch verified','Metal: QuartzCore glass verified'])assert.ok(log.includes(text),text);
    assert.equal((log.match(/Metal: IOSurface [a-f0-9]{8}/g)||[]).length,4);
    assert.ok((log.match(/WebGPU completed \d+ Metal ops/g)||[]).length>=7);
    if(system){
      assert.ok(log.includes('Darwin Bootstrapper Version'));
      assert.ok(!log.includes('WEB-SWAP-UNAVAILABLE'));
      assert.ok(await page.isHidden('#snapshot'));
      console.log('Virtual Metal system reached launchd');
      if(process.env.OBSERVE){
        let size=log.length;
        for(let i=0;i<Number(process.env.OBSERVE);i++){
          await page.waitForTimeout(5000);
          const next=await page.innerText('#log');
          console.log((await page.innerText('#status')),(size>=next.length?next.slice(-450):next.slice(size)).split('\n').filter(l=>/GPU|Metal|backboardd|panel link/i.test(l)).slice(-12).join('\n'));
          size=next.length;
          if(await page.isVisible('#start'))throw Error('System halted during observation');
          if(await page.isVisible('#screen')){
            console.log('System panel visible',await page.locator('#screen').getAttribute('data-backend'));
            if(process.env.CAPTURE)await page.screenshot({path:process.env.CAPTURE});
            break;
          }
        }
      }
      await page.click('#stop');
    }else assert.equal(await page.innerText('#status'),'Guest Metal verified');
    console.log(log.split('\n').filter(l=>l.includes('Metal:')||l.includes('WebGPU completed')||l.includes('Translated guest')).join('\n'));
  }catch(error){console.error((await page.innerText('#log')).slice(-50000));throw error;}
  assert.deepEqual(errors,[]);
  assert.deepEqual(requests,url.startsWith('http')?[url]:[]);
  assert.deepEqual(stamps(),before);
  console.log('Guest readback verified. Disks unchanged.');
}finally{await browser.close();}
