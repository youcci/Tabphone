// End-to-end cold launch benchmark for the stock 24B156 Home layout.
// Run on a fresh one-shot launcher URL. No VM or GPU hooks are installed.
import {chromium} from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {stockScreen,dragScreen} from '../../app/metal-home-check.mjs';

const [url,folder,output]=process.argv.slice(2);
assert.equal(new URL(url).hostname,'127.0.0.1');
const files=['Image','rootfs.img','data.img'].map(f=>path.resolve(folder,f));
const stamps=()=>files.map(f=>fs.statSync(f).mtimeMs),before=stamps();
const steps=[
  ['home','home',[0.615,0.466]],
  ['clock','clock',[0.602,0.932]],
  ['stopwatch','stopwatch','home'],
  ['home','back',[0.615,0.697]],
  ['settings','settings','home'],
  ['home','after-settings','panel'],
  ['panel','panel','home'],
  ['home','dismiss']
];
if(output)fs.mkdirSync(output,{recursive:true});
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
  const page=await browser.newPage({viewport:{width:1380,height:910}});
  const capture=name=>output&&page.screenshot({path:path.join(output,name+'.png')});
  const requests=[],errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',req=>{if(/^https?:/.test(req.url()))requests.push(req.url());});
  // PROFILE_JIT=1 samples local counters from the release build. URL
  // fragments stay in the browser and do not change the launch request.
  const profile=process.env.PROFILE_JIT==='1';
  if(profile){
    assert.ok(output,'Provide a directory for profile.jsonl');
    const file=path.join(output,'profile.jsonl'),prefix='[Tabphone profile] ';
    fs.writeFileSync(file,'');
    page.on('console',message=>{
      const text=message.text();
      if(text.startsWith(prefix)){
        const sample=JSON.parse(text.slice(prefix.length));
        fs.appendFileSync(file,JSON.stringify({elapsed:performance.now()-start,...sample})+'\n');
      }
    });
  }
  await page.goto(profile?url+'#jit-profile':url);
  await page.setInputFiles('#picker',files);
  await page.click('#virtual');
  assert.ok(await page.isChecked('#virtual'));
  assert.equal(await page.inputValue('#cores'),'4');
  const start=performance.now();
  let since=start;
  await page.click('#start');
  await page.waitForFunction(()=>!document.querySelector('#start').hidden||
    document.querySelector('#log').textContent.includes('Darwin Bootstrapper Version'),null,{timeout:210000});
  let last=await page.innerText('#log');
  assert.match(last,/Metal: QuartzCore glass verified/);
  assert.match(last,/Metal: outline coordinates verified/);
  assert.match(last,/Darwin Bootstrapper Version/);
  console.log('Cold launchd',((performance.now()-start)/1000).toFixed(3));
  let wake=-100,k=0,glass='',swipe=-100,lockAt;
  const times={};
  for(let i=0;k<steps.length;i++){
    const [screen,name,action]=steps[k];
    await page.waitForTimeout(k?750:2000);
    const next=await page.innerText('#log'),tail=last.slice(-512);
    const pos=next.startsWith(last)?last.length-tail.length:next.lastIndexOf(tail);
    const fresh=pos<0?next:next.slice(pos+tail.length);
    last=next;
    for(const line of fresh.split('\n')){
      if(/\[GPU\]|guest breakpoint|guest fault|abort_with|ended without notice|panel link|panic/.test(line))console.log(line.slice(0,240));
      if(line.includes('QuartzCore glass executed:'))glass+=' '+line;
    }
    const state=await page.innerText('#status');
    if(!(i%5))console.log(i,state,((performance.now()-start)/1000).toFixed(2));
    if(await page.isVisible('#start'))throw Error('Guest stopped. '+last.slice(-600));
    assert.doesNotMatch(fresh,/Rejected Metal buffer|Rejected GPU call|pipeline rejected|Metal link failed/i);
    if(!k&&state==='Display asleep'&&i-wake>32){
      await page.click('[data-key="48"]');wake=i;console.log('WAKE');
    }
    // Display connection alone can still show the boot logo. Give the
    // wallpaper time to start. It can arrive after the unlock animation,
    // so also allow a swipe after the lock compositor has run for 70 s.
    if(!k&&glass.includes('glass_background_'))lockAt??=performance.now();
    if(!k&&state==='Display connected'&&i-swipe>=20&&lockAt!==undefined&&
       (await stockScreen(page,'lock')||(!glass.includes('glass_background_sdf_')&&performance.now()-lockAt>70000))){
      await capture('lock');
      await page.click('[data-key="swipe"]');swipe=i;console.log('SWIPE');
    }
    if(i%3===0)await capture('latest');
    if(state==='Display connected'&&await stockScreen(page,screen)){
      const now=performance.now();
      times[name]=Number(((now-since)/1000).toFixed(3));
      console.log('FOUND',name,times[name],'total',((now-start)/1000).toFixed(3));
      assert.equal(await page.locator('#screen').getAttribute('data-backend'),'WebGPU');
      assert.ok(await page.isHidden('#glass-label'));
      await capture(name);
      k++;
      if(!action)break;
      await page.waitForTimeout(5000);
      since=performance.now();
      console.log('START',action);
      if(action==='home')await page.click('[data-key="64"]');
      else if(action==='panel')await dragScreen(page,[0.89,0.008],[0.89,0.70]);
      else{
        const b=await page.locator('#screen').boundingBox();
        await page.mouse.click(b.x+action[0]*b.width,b.y+action[1]*b.height);
      }
    }else if(performance.now()-since>(k?110000:1050000))throw Error('Timeout waiting for '+name);
  }

  // Check page swipes separately from the launch timings.
  console.log('Main sequence',JSON.stringify(times));
  assert.ok(fs.statSync(output+'/profile.jsonl').size>0);
  for (const stage of ['page2','library','return']){
    await page.waitForTimeout(13000);
    const started=performance.now();
    console.log('EXTRA',stage,((started-start)/1000).toFixed(2));
    if(stage==='return')await page.click('[data-key="64"]');
    else await dragScreen(page,[0.92,0.56],[0.055,0.56]);
    for(let i=0;i<(stage==="library"?64:45);i++){
      await page.waitForTimeout(1000);
      const next=await page.innerText('#log'),tail=last.slice(-512);
      const pos=next.startsWith(last)?last.length-tail.length:next.lastIndexOf(tail);
      const fresh=pos<0?next:next.slice(pos+tail.length);
      last=next;
      for(const line of fresh.split('\n'))if(/\[GPU\]|guest breakpoint|guest fault|abort_with|panel link|panic/.test(line))console.log(line.slice(0,240));
      if(await page.isVisible('#start'))throw Error('Guest stopped. '+last.slice(-1100));
      assert.doesNotMatch(fresh,/Rejected Metal buffer|Rejected GPU call|pipeline rejected|Metal link failed/i);
      if(i%4===0)await capture('latest');
      if(i===9||i===19)await capture(stage+'-'+(i+1));
      if(stage==='return'&&await stockScreen(page,'home'))break;
      if(stage==='page2'&&i===25&&await stockScreen(page,'home')){
        await dragScreen(page,[0.92,0.42],[0.055,0.42]);
      }
    }
    await capture(stage);
    console.log('CAPTURED',stage,((performance.now()-started)/1000).toFixed(2));
  }
  await page.click('#stop');
  assert.match(glass,/glass_background_(?!sdf_)\w+/);
  assert.match(glass,/glass_background_sdf_/);
  assert.match(glass,/glass_foreground_/);
  assert.deepEqual(errors,[]);
  assert.deepEqual(stamps(),before);
  assert.deepEqual(requests,[url]);
  console.log('Inputs unchanged, only initial request. System background and foreground glass completed.');
  console.log(JSON.stringify(times));
}finally{await browser.close();}
