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
      'Metal: signal before wait verified','Metal: shared event handle verified','Translated guest compute kernel D8F18H','Translated guest compute kernel D8F18V','Translated guest compute kernel U16P3F3H','Translated guest compute kernel U16P3F3V',
      'Metal: R8 and BGRA filters verified','Metal: compute verified','Metal: one-byte buffers verified','Metal: cube and array slices verified',
      'Metal: mip render target and residency verified','Metal: R8 mip tails verified','Metal: private heap and 3D blit verified',
      'Metal: blit verified','Translated guest vertex and fragment pair','glass_background_minimal_lpf',
      'glass_background_r_lpf','glass_background_c_lpf','glass_background_cr_lpf','Metal: IOSurface and shared events verified',
      'std_vert1_lph + luma_boost_lph','Metal: framebuffer fetch verified','Metal: QuartzCore glass verified'])assert.ok(log.includes(text),text);
    const test=log.split('Metal: QuartzCore glass verified')[0];
    assert.equal(new Set(test.match(/Metal: IOSurface [a-f0-9]{8}/g)).size,4);
    assert.equal((test.match(/WebGPU completed \d+ Metal ops/g)||[]).length,10);
    assert.doesNotMatch(test,/Rejected Metal buffer|Rejected GPU call|pipeline rejected/i);
    if(system){
      assert.ok(log.includes('Darwin Bootstrapper Version'));
      assert.ok(!log.includes('WEB-SWAP-UNAVAILABLE'));
      assert.ok(await page.isHidden('#snapshot'));
      console.log('Virtual Metal system reached launchd');
      if(process.env.OBSERVE){
        let previous=log,connected=false,wake=-Infinity;
        for(let i=0;i<Number(process.env.OBSERVE);i++){
          await page.waitForTimeout(5000);
          const next=await page.innerText('#log');
          // The UI trims older console text as services start. Retain the
          // overlap so a single pipeline failure cannot scroll past the test.
          const tail=previous.slice(-512),pos=next.startsWith(previous)?previous.length-tail.length:next.indexOf(tail);
          const fresh=pos<0?next:next.slice(pos+tail.length);
          for(const row of fresh.split('\n'))if(/guest breakpoint|abort_with|approximate time|guest fault/i.test(row))console.log(row.slice(0,170));
          const status=await page.innerText('#status');
          console.log(i,status,fresh.split('\n').filter(l=>l.includes('[GPU]')||l.includes('panel link')).join('\n'));
          if(process.env.STRICT_METAL==='1')assert.doesNotMatch(fresh,/Rejected Metal buffer|Rejected GPU call|pipeline rejected/i);
          previous=next;
          if(process.env.WAKE_DISPLAY==='1'&&status==='Display asleep'&&i-wake>12){
            await page.click('[data-key="48"]');wake=i;
          }
          if(status==='Display connected'&&i-wake===5)await page.click('[data-key="swipe"]');
          if(await page.isVisible('#start'))throw Error('System halted during observation');
          if(await page.isVisible('#screen')){
            if(!connected){
              const systemLog=next.split('Darwin Bootstrapper Version').at(-1);
              assert.match(systemLog,/Translated guest vertex and fragment pair fixed_vert_lph_spc/);
              assert.match(systemLog,/IOSurface \d+ plane 0 \d+x\d+/);
              assert.match(systemLog,/WebGPU completed \d+ Metal ops, 1 shared write/);
              assert.equal(await page.locator('#screen').getAttribute('data-backend'),'WebGPU');
              console.log('Direct system compositor submitted a frame');
              connected=true;
            }
            if(process.env.CAPTURE)await page.screenshot({path:process.env.CAPTURE});
            if(i%10===0||i-wake===3)await page.screenshot({path:'evolve/edge-boot-'+i+'.png'});
            if(fs.existsSync('evolve/edge-boot.done'))break;
            if(!process.env.LONG_BOOT)break;
          }
        }
        assert.ok(connected,'No Metal system frame during observation');
      }
      await page.click('#stop');
    }else assert.equal(await page.innerText('#status'),'Guest Metal verified');
    console.log(log.split('\n').filter(l=>l.includes('Metal:')||l.includes('WebGPU completed')||l.includes('Translated guest')).join('\n'));
  }catch(error){console.error((await page.innerText('#log')).split('\n').filter(l=>l.includes('[GPU]')||l.includes('abort_with')).slice(-30).join('\n'));throw error;}
  assert.deepEqual(errors,[]);
  assert.deepEqual(requests,url.startsWith('http')?[url]:[]);
  assert.deepEqual(stamps(),before);
  console.log('Guest readback verified. Disks unchanged.');
}finally{await browser.close();}
