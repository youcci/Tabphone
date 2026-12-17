// SPDX-License-Identifier: AGPL-3.0-only
// Regression check for the observed 24B156 layouts. No captures in the source kit.
import {chromium} from 'playwright-core';
import {gridState} from './grid-check.mjs';
import {stockScreen} from '../app/metal-home-check.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
const dir=resolve(process.argv[2]||'../../outputs');
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
  const page=await browser.newPage();
  // The incomplete 2× Home grid previously caused a second unlock swipe.
  const partial=readFileSync(resolve(dir,'Tabphone-mercury-partial.png')).toString('base64');
  await page.setContent('<img id="screen" src="data:image/png;base64,'+partial+'">');
  for(const width of [301,280,340]){
    await page.locator('#screen').evaluate((img,w)=>{img.width=w;},width);
    assert.deepEqual(await gridState(page),{icons:false,wallpaper:false,locked:false});
    assert.equal(await stockScreen(page,'lock'),false);
    assert.equal(await stockScreen(page,'home'),false);
  }
  console.log('Partial Home with unloaded icons at three sizes passed');
  for(const name of ['boot','Lock','0.3.1-swipe','0.3.1-Home','diagnostic-Lock',
      'diagnostic-transition','diagnostic-settled','diagnostic-app']){
    const b64=readFileSync(resolve(dir,'Tabphone-unkernel-'+name+'.png')).toString('base64');
    await page.setContent('<img id="screen" src="data:image/png;base64,'+b64+'">');
    const {icons,wallpaper,locked}=await gridState(page);
    const clock=await stockScreen(page,'clock');
    console.log(name,{icons,wallpaper,clock,locked});
    assert.equal(locked,name.endsWith('Lock'));
    assert.equal(icons,name==='0.3.1-Home'||name==='diagnostic-settled');
    assert.equal(icons&&wallpaper,name==='diagnostic-settled');
    assert.equal(clock,name==='diagnostic-app');
  }
  for(const variant of ['ARM64','ARM64-launcher'])for(const name of ['Lock','Home','Clock','Stopwatch','Return']){
    const b64=readFileSync(resolve(dir,'Tabphone-'+variant+'-'+name+'.png')).toString('base64');
    await page.setContent('<img id="screen" src="data:image/png;base64,'+b64+'">');
    const {icons,wallpaper,locked}=await gridState(page);
    const clock=await stockScreen(page,'clock'),stopwatch=await stockScreen(page,'stopwatch');
    assert.equal(locked,name==='Lock');
    assert.equal(icons&&wallpaper,name==='Home'||name==='Return');
    assert.equal(clock,name==='Clock');
    assert.equal(stopwatch,name==='Stopwatch');
    console.log(variant,name,{icons,wallpaper,locked,clock,stopwatch});
    // At 1290 × 908 the visitor page presents a slightly different
    // screen size. Text and thin icon strokes are antialiased again.
    await page.locator('#screen').evaluate(img=>{img.width=302;img.height=652;});
    assert.equal(await stockScreen(page,'clock'),name==='Clock');
    assert.equal(await stockScreen(page,'stopwatch'),name==='Stopwatch');
    assert.equal((await gridState(page)).icons,name==='Home'||name==='Return');
  }
}finally{await browser.close();}
