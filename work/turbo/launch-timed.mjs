// Real guest Metal integration test, using a local iOS image and no checkpoint.
import {stockHome,stockScreen,dragScreen} from '../app/metal-home-check.mjs';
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
  const settings=process.env.CHECK_SETTINGS==='1';
  const clock=process.env.CHECK_CLOCK==='1';
  assert.ok(!(settings&&clock),'Select one app per cold boot');
  const home=settings||clock||process.env.CHECK_HOME==='1';
  const system=home||process.env.METAL_BOOT==='1';
  if(home){
    assert.ok(await page.evaluate(()=>crossOriginIsolated),'Use the one-shot launcher URL for a four-core boot');
    assert.equal(await page.inputValue('#cores'),'4');
  }
  await page.click(system?'#virtual':'#metal');
  const started=performance.now();
  await page.click('#start');
  try{
    await page.waitForFunction(()=>document.querySelector('#start').hidden===false||
      document.querySelector('#log').textContent.includes('Darwin Bootstrapper Version'),null,{timeout:160000});
    console.log('seconds', (performance.now()-started)/1000);
    const log=await page.innerText('#log');
    for(const text of ['RgfxMetalDevice','Metal queue opened','WebGPU completed 7 Metal ops',
      'Metal: signal before wait verified','Metal: shared event handle verified','Translated guest compute kernel D8F18H','Translated guest compute kernel D8F18V','Translated guest compute kernel U16P3F3H','Translated guest compute kernel U16P3F3V',
      'Metal: R8 and BGRA filters verified','Metal: compute verified','Metal: one-byte buffers verified','Metal: cube and array slices verified',
      'Metal: mip render target and residency verified','Metal: R8 mip tails verified','Metal: private heap and 3D blit verified',
      'downsample_blur_vert_lph + alpha_threshold_lph','downsample_blur_vert_lph + alpha_smooth_threshold_lph',
      'std_vert1_lph + brim_init_lph','variable_blur_vert_lph + brim_jump_lph',
      'variable_blur_vert_lph + brim_outline_lph','Metal: outline coordinates verified',
      'Metal: alpha thresholds verified','downsample_blur_vert_lph + downsample_8_frag_lph','Metal: wake blur verified','Metal: blit verified','Translated guest vertex and fragment pair','glass_background_minimal_lpf',
      'glass_background_r_lpf','glass_background_c_lpf','glass_background_cr_lpf','Metal: IOSurface and shared events verified',
      'std_vert1_lph + luma_boost_lph','Metal: framebuffer fetch verified','Metal: QuartzCore glass verified'])assert.ok(log.includes(text),text);
    const test=log.split('Metal: QuartzCore glass verified')[0];
    assert.equal(new Set(test.match(/Metal: IOSurface [a-f0-9]{8}/g)).size,18);
    for(const suffix of ['lpf','lph'])assert.ok(test.includes('variable_blur_vert_'+suffix+' + glass_foreground_'+suffix));
    for(const suffix of ['lpf','lph'])for(const mode of ['r','minimal','cr','c','e','re','ce','all']){
      const pair='variable_blur_vert_'+suffix+' + glass_background_'+mode+'_'+suffix;
      assert.ok(test.includes(pair),pair);
    }
    assert.equal((test.match(/WebGPU completed \d+ Metal ops/g)||[]).length,28);
    assert.doesNotMatch(test,/Rejected Metal buffer|Rejected GPU call|pipeline rejected/i);
    if(system){
      assert.ok(log.includes('Darwin Bootstrapper Version'));
      assert.ok(!log.includes('WEB-SWAP-UNAVAILABLE'));
      assert.ok(await page.isHidden('#snapshot'));
      console.log('Virtual Metal system reached launchd');
      if(home||process.env.OBSERVE){
        let glassBackground=false,analyticBackground=false,reached=false,swipe=-Infinity;
        let previous=log,connected=false,wake=-Infinity;
        let stage='home',since=0,appGlass=false,panelGlass=false,foreground=false;
        const tap=async(x,y)=>{
          const b=await page.locator('#screen').boundingBox();
          await page.mouse.click(b.x+b.width*x,b.y+b.height*y);
        };
        const capture=async name=>{
          if(process.env.CAPTURE)await page.screenshot({path:process.env.CAPTURE+'.'+name+'.png'});
        };
        for(let i=0;i<Number(process.env.OBSERVE||(settings||clock?420:300));i++){
          await page.waitForTimeout(5000);
          const next=await page.innerText('#log');
          // The UI trims older console text as services start. Retain the
          // overlap so a single pipeline failure cannot scroll past the test.
          const tail=previous.slice(-512),pos=next.startsWith(previous)?previous.length-tail.length:next.indexOf(tail);
          const fresh=pos<0?next:next.slice(pos+tail.length);
          const status=await page.innerText('#status');
          console.log(status,fresh.split('\n').filter(l=>l.includes('[GPU]')||l.includes('panel link')).join('\n'));
          if(home||process.env.STRICT_METAL==='1')assert.doesNotMatch(fresh,/Rejected Metal buffer|Rejected GPU call|pipeline rejected/i);
          previous=next;
          if((home||process.env.WAKE_DISPLAY==='1')&&status==='Display asleep'&&i-wake>12){
            await page.click('[data-key="48"]');wake=i;
          }
          // Only count draws completed after the conformance process exits.
          const glass=fresh.split('Darwin Bootstrapper Version').at(-1).split('\n')
            .filter(line=>line.includes('QuartzCore glass executed:')).join(' ');
          // Home uses both a distance texture and analytical shapes.
          // A separate foreground shader is only requested in some apps.
          glassBackground||=/glass_background_(?!sdf_)\w+/.test(glass);
          analyticBackground||=glass.includes('glass_background_sdf_');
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
            if(home){
              if(stage==='home'&&glassBackground&&analyticBackground&&await stockHome(page)){
                assert.equal(await page.locator('#screen').getAttribute('data-backend'),'WebGPU');
                assert.ok(await page.isHidden('#glass-label'));
                reached=true;console.log('Stock Home landmarks and system QuartzCore glass draws verified');
                if(!settings&&!clock)break;
                await capture('home');
                stage='launch';since=i;
              }else if(stage==='launch'&&i-since>=3&&await stockHome(page)){
                await tap(0.615,clock?0.466:0.697);
                stage=clock?'clock':'settings';
              }else if(stage==='clock'&&await stockScreen(page,'clock')){
                await capture('clock');
                console.log('World Clock visible');
                await tap(0.602,0.932);
                stage='stopwatch';
              }else if(stage==='stopwatch'){
                foreground||=glass.includes('glass_foreground_');
                if(foreground&&await stockScreen(page,'stopwatch')){
                  await capture('stopwatch');
                  console.log('Stopwatch with completed foreground glass draw');
                  stage='done';break;
                }
              }else if(stage==='settings'){
                appGlass||=glass.includes('glass_background_sdf_');
                if(appGlass&&await stockScreen(page,'settings')){
                  await capture('settings');
                  console.log('Settings with a completed analytical glass pass');
                  await dragScreen(page,[0.5,0.76],[0.5,0.23]);
                  stage='scroll';since=i;
                }
              }else if(stage==='scroll'&&i-since>=6&&!await stockScreen(page,'settings')){
                await capture('scroll');
                await dragScreen(page,[0.89,0.008],[0.89,0.70]);
                stage='panel';
              }else if(stage==='panel'){
                panelGlass||=glass.includes('glass_background_sdf_');
                if(panelGlass&&await stockScreen(page,'panel')){
                  await capture('panel');
                  console.log('Control Center over Settings with completed QuartzCore glass draws');
                  stage='done';break;
                }
              }
            }else if(!process.env.LONG_BOOT)break;
          }
          if(status==='Display connected'&&i-swipe>=12&&
            (home?!reached&&glassBackground&&!analyticBackground&&i-wake>=3:i-wake===5)){
            await page.click('[data-key="swipe"]');swipe=i;
          }
        }
        assert.ok(connected,'No Metal system frame during observation');
        if(home)assert.ok(reached,'No verified stock Home with completed glass draws');
        if(settings||clock)assert.equal(stage,'done','Cold boot stalled at '+stage);
      }
      await page.click('#stop');
    }else{
      assert.equal(await page.innerText('#status'),'Guest Metal verified');
      assert.match(await page.innerText('#hint'),/28 command buffers and 18 QuartzCore glass shaders/);
    }
    console.log(log.split('\n').filter(l=>l.includes('Metal:')||l.includes('WebGPU completed')||l.includes('Translated guest')).join('\n'));
  }catch(error){console.error((await page.innerText('#log')).slice(-1800));throw error;}
  assert.deepEqual(errors,[]);
  assert.deepEqual(requests,url.startsWith('http')?[url]:[]);
  assert.deepEqual(stamps(),before);
  console.log('Guest readback verified. Disks unchanged.');
}finally{await browser.close();}
