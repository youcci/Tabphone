// SPDX-License-Identifier: AGPL-3.0-only
import {chromium} from 'playwright-core';
import {staticOrigin} from './static-test.mjs';
import {serve,bundle,guestVersion,jitBudget,systemCPUs,refresh,visitor} from './server.mjs';
import {resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {appendFileSync,mkdirSync,readdirSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {stockScreen,dragScreen} from '../app/metal-home-check.mjs';
import {gridState} from './grid-check.mjs';
import {installMovement,installIconTravel,continuousDrag,measureMotion} from './movement.mjs';
import {installTimeline} from './timeline.mjs';
import {workerSampler} from './host-profile.mjs';
import assert from 'node:assert/strict';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const captures=resolve(process.env.LAB_CAPTURES||'.');
mkdirSync(captures,{recursive:true});
const shot=name=>({path:resolve(captures,name+'.png')});
const pkgDir=process.env.LAB_PACKAGE?resolve(process.env.LAB_PACKAGE):null;
const isVisitor=visitor||!!pkgDir;
async function testOrigin(){
  if(pkgDir){
    const child=spawn(process.execPath,[resolve(pkgDir,'start.cjs')],{stdio:['ignore','pipe','inherit']});
    const rl=createInterface({input:child.stdout});
    let pkgUrl;
    for await(const line of rl)if(line.startsWith('http://127.0.0.1:')){pkgUrl=line.trim();break;}
    if(!pkgUrl){child.kill('SIGTERM');throw Error('Package server did not print URL');}
    const hashes={};
    const bdir=resolve(pkgDir,'browser');
    for(const name of readdirSync(bdir))hashes[name]=createHash('sha256').update(readFileSync(resolve(bdir,name))).digest('hex');
    return {server:{close(){child.kill('SIGTERM');}},url:pkgUrl,hashes};
  }
  // Combined screen and CPU traces can identify a missing service only
  // if we can distinguish sleeping processes from ones that never started.
  if(process.env.LAB_LIBRARIES==='1'&&process.env.LAB_SCANOUT==='1')
    process.env.LAB_START_WATCH??='1';
  if(!process.env.LAB_STATIC)return serve();
  const {assets,hashes}=await bundle();
  return {...await staticOrigin(process.env.LAB_STATIC,assets),hashes};
}
const {server,url,hashes}=await testOrigin();
let browser;
const boot=process.argv.includes('--boot');
const allowGrid=process.argv.includes('--allow-grid');
const interactions=process.argv.includes('--interactions');
const profile=process.env.LAB_PROFILE==='1';
const timeline=process.env.LAB_TIMELINE==='1';
const followRetry=process.argv.includes('--follow-retry');
const singleStart=process.argv.includes('--first-presentation');
if(singleStart&&(!boot||!timeline||followRetry||interactions||process.env.LAB_RECOVER==='1'||
    process.argv.some(x=>['--drag','--resume','--clock','--app-resume','--extended','--cycle-clock'].includes(x))))
  throw Error('Use --first-presentation with one boot, a timeline and no interaction options');
const startupOnly=process.argv.includes('--startup-only');
if(startupOnly&&(!followRetry||interactions||process.argv.some(x=>['--drag','--resume','--clock','--app-resume','--extended','--cycle-clock'].includes(x))))
  throw Error('Use --startup-only with --boot --follow-retry and no interaction options');
if(followRetry&&(!timeline||!boot||process.env.LAB_RECOVER!=='1'||process.env.LAB_HOST_PROFILE==='1'))
  throw Error('A retry follow-up needs a recovery system run with a timeline and no host sampler');
const activity=process.env.LAB_ACTIVITY==='1';
const sweep=process.env.LAB_SWEEP==='1';
const frameMoves=process.env.LAB_FRAME_MOVES==='1';
const panelDeadlineMs=Number(process.env.LAB_PANEL_MS??(sweep?90000:0));
assert.ok(Number.isSafeInteger(panelDeadlineMs)&&(!panelDeadlineMs||panelDeadlineMs>=45000));
const drag=sweep||process.argv.includes('--drag');
if(drag&&(!timeline||!interactions||!boot))throw Error('Drag needs boot, interactions and timeline');
const hostProfile=process.env.LAB_HOST_PROFILE==='1';
if(profile)writeFileSync(resolve(captures,'profile.jsonl'),'');
try{
  const executable=process.env.LAB_BROWSER?{executablePath:resolve(process.env.LAB_BROWSER)}:{channel:'chromium'};
  browser=await chromium.launch({...executable,chromiumSandbox:true,timeout:140000});
  const files=(boot?['rootfs.img','data.img']:['Image','rootfs.img','data.img']).map(f=>resolve('../inputs',f));
  const stamps=()=>files.map(f=>{const s=statSync(f);return [s.size,s.mtimeMs];});
  const before=stamps();
  const metrics={browser:browser.version(),package:pkgDir||undefined,guestVersion,jitBudget,hashes,profile,systemCPUs,refresh,
    visitor:isVisitor,hostProfile,sweep,motionRate:Number(process.env.LAB_DRAG_HZ||0),scanout:process.env.LAB_SCANOUT==='1',catchup:process.env.LAB_CATCHUP==='1',libraries:process.env.LAB_LIBRARIES==='1',timestamps:process.env.LAB_STAMPS==='1',engine:process.env.LAB_ENGINE||'stock',
    jitV2:process.env.LAB_JIT_V2==='1',wordLookup:process.env.LAB_WORDS==='1',mach:process.env.LAB_MACH==='1',
    batch:process.env.LAB_BATCH==='1',pace:process.env.LAB_PACE==='1',timeline,activity,
    locality:process.env.LAB_LOCALITY==='1',
    leaders:process.env.LAB_LEADERS==='1',
    parallelIO:process.env.LAB_PARALLEL_IO==='1',caAsync:process.env.LAB_CA_ASYNC==='1',
    groupedIO:process.env.LAB_GROUP_IO==='1',
    noASTC:process.env.LAB_NO_ASTC==='1',scalar:process.env.LAB_SCALAR==='1',half:process.env.LAB_HALF==='1',rowReads:process.env.LAB_ROWS==='1',
    gpuResident:process.env.LAB_GPU_RESIDENT==='1',
    combinedCompletions:process.env.LAB_COMPLETIONS==='1',
    mercury:process.env.LAB_MERCURY==='1',renderBox:process.env.LAB_RENDERBOX==='1',rbAir:process.env.LAB_RB_AIR==='1',rbIcons:process.env.LAB_RB_ICONS==='1',
    pool:process.env.LAB_POOL==='1',readAhead:process.env.LAB_READ_AHEAD==='1',share:process.env.LAB_SHARE==='1',moduleKiB:Number(process.env.LAB_MODULE_KIB||0),
    foreground:process.env.LAB_FOREGROUND==='1',latency:process.env.LAB_LATENCY==='1',asyncMailbox:process.env.LAB_ASYNC==='1',reduced:process.env.LAB_REDUCED==='1',clockDivisor:Number(process.env.LAB_CLOCK_DIVISOR||1),ramMiB:Number(process.env.LAB_SYSTEM_MIB||3072)};
  const page=await browser.newPage({viewport:{width:1290,height:908}});
  if(singleStart)metrics.singleStart=true;
  if(process.env.LAB_BOOT_WAITS==='1')metrics.bootWaits=true;
  if(process.env.LAB_BOOT_WAITS==='steps')metrics.bootSteps=true;
  if(panelDeadlineMs)metrics.panelDeadlineMs=panelDeadlineMs;
  if(process.env.LAB_YCBCR==='1')metrics.ycbcr=true;
  if(process.env.LAB_QUICK_RETRY==='1')metrics.quickRetry=true;
  const probe420=process.argv.includes('--probe-420');
  if(probe420&&(!boot||!metrics.ycbcr||!timeline||!drag))
    throw Error('The two-plane test needs LAB_YCBCR, a timeline and a full drag trial');
  if(process.env.LAB_HOME_CPU!==undefined){
    if(!boot||process.argv.some(x=>['--resume','--app-resume'].includes(x)))
      throw Error('The affinity diagnostic needs one continuous boot');
    metrics.homeCPU=Number(process.env.LAB_HOME_CPU);
  }
  if(['sched','near-sched','reasons'].includes(metrics.engine)){
    if(!boot||!timeline||process.argv.some(x=>['--resume','--app-resume'].includes(x)))
      throw Error('The scheduling diagnostic needs one continuous boot');
    const path=resolve(captures,'schedule.jsonl');
    writeFileSync(path,'');
    page.on('console',m=>{
      const line=m.text();
      if(line.startsWith('LABSCHED '))appendFileSync(path,line.slice(9)+'\n');
    });
  }
  let host;
  if(hostProfile){
    if(!boot||process.argv.some(arg=>['--resume','--app-resume'].includes(arg)))
      throw Error('Host samples need a continuous system run');
    const file=resolve(captures,'host.jsonl');
    writeFileSync(file,'');
    host=await workerSampler(browser,url,systemCPUs,line=>{
      appendFileSync(file,JSON.stringify(line)+'\n');
      console.log('Profiled',line.label,line.all.workers,'workers',line.all.hits,'samples');
    });
  }
  if(drag)await page.addInitScript(installMovement);
  if(drag&&frameMoves)await page.addInitScript(installIconTravel);
  if(timeline)await page.addInitScript(installTimeline);
  if(process.env.LAB_STATIC||process.env.LAB_BROWSER){
    const session=await browser.newBrowserCDPSession();
    console.log({browser:browser.version(),renderers:(await session.send('SystemInfo.getProcessInfo')).processInfo.filter(p=>p.type==='renderer').map(p=>p.id)});
    metrics.staticExport=!!process.env.LAB_STATIC;
  }
  const errors=[];
  if(['stats','pairs','slidestats','xstats','bstats','foldstats','coherestats','cachestats','cache64stats','cache128stats','cache262stats','tier1stats','interpstats','turbostats'].includes(metrics.engine))writeFileSync(resolve(captures,'cpu.jsonl'),'');
  page.on('console',m=>{
    if(m.text().startsWith('LABMETRICS '))appendFileSync(resolve(captures,'telemetry.jsonl'),m.text().slice(11)+'\n');
    if(['stats','pairs','slidestats','xstats','bstats','foldstats','coherestats','cachestats','cache64stats','cache128stats','cache262stats','tier1stats','interpstats','turbostats'].includes(metrics.engine)&&m.text().startsWith('LABCPU '))appendFileSync(resolve(captures,'cpu.jsonl'),m.text().slice(7)+'\n');
  });
  await page.addInitScript(()=>{
    window.framesMs=[];window.inputMs=[];
    addEventListener('pointerdown',e=>{
      if(e.target.id==='screen'||e.target.id==='swipe'||e.target.id==='snapshot'){
        window.inputMs.push({control:e.target.id,ms:performance.now(),frame:window.framesMs.length});
      }
    },true);
    addEventListener('DOMContentLoaded',()=>{
      new MutationObserver(()=>window.framesMs.push(performance.now())).observe(document.querySelector('#screen'),{attributes:true,attributeFilter:['data-frames']});
    });
  });
  if(activity){
    const path=resolve(captures,'activity.jsonl');
    writeFileSync(path,'');
    page.on('console',m=>{
      if(m.text().startsWith('LABACTIVITY '))appendFileSync(path,m.text().slice(12)+'\n');
    });
  }
  if(process.env.LAB_RB_TRACE==='1'){
    const seen=new Set();
    page.on('console',m=>{
      const row=m.text();
      if(/^RB(TRACE|SAMPLER|RANGE) /.test(row)&&!seen.has(row)&&seen.size<1024){
        seen.add(row);console.log(row.slice(0,2048));
      }
    });
  }
  if(process.env.LAB_FIXED_TRACE==='1')page.on('console',m=>{
    if(m.text().startsWith('LABFIXED '))appendFileSync(resolve(captures,'fixed.jsonl'),m.text().slice(9)+'\n');
  });
  if(profile)page.on('console',m=>{
    if(m.text().startsWith('LABPROFILE '))appendFileSync(resolve(captures,'profile.jsonl'),m.text().slice(11)+'\n');
  });
  page.on('pageerror',err=>{errors.push(err.message);console.log(String(err));});
  page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(-800));});
  page.on('request',req=>{if(!req.url().startsWith(url)||req.method()!=='GET')errors.push('Unexpected request');});
  await page.goto(url);
  await page.setInputFiles('#files',files);
  if(isVisitor){
    assert.ok(boot,'The visitor page runs only the system');
    assert.equal(await page.inputValue('#mode'),'boot');
    assert.equal(await page.inputValue('#guest'),'0.3.1');
  }else{
    if(process.argv.includes('--new-guest'))await page.selectOption('#guest','0.3.1');
    await page.selectOption('#mode',boot?'boot':'compare');
  }
  await page.click('#start');
  try{
    if(!boot){
      await page.waitForFunction(()=>!document.querySelector('#start').disabled,null,{timeout:160000});
      await page.screenshot({...shot('compare'),fullPage:true});
      assert.equal(await page.innerText('#status'),'Comparison complete');
      assert.match(await page.innerText('#probe'),/18 matching/);
      console.log(await page.innerText('#bench'));
    }else{
      let nextWake=0,nextSwipe=0,frames=0,log='',home=false,firstGlass,profileBegan;
      const readLog=async()=>{
        // The visitor console is collapsed by default. Its innerText can be
        // empty even while the log is receiving guest startup messages.
        const current=await page.textContent('#log');
        const index=current.lastIndexOf(log.slice(-120));
        const fresh=current.slice(!log||index<0?0:index+Math.min(log.length,120));
        if(metrics.ycbcr){
          if(current.includes('IOSurface 500 ')&&/IOSurface 500 \d+x\d+ 420[fv]/.test(current))
            metrics.planeTexture=true;
          if(current.includes('WebGPU converted IOSurface 500'))metrics.planeConversion=true;
        }
        if(metrics.homeCPU!==undefined){
          if(current.includes('[VM] Home leader affinity failed'))throw Error('Could not set SpringBoard affinity');
          const cpu=current.match(/\[VM\] Home leader affinity confirmed (\d+)\s/);
          if(cpu)metrics.homeCPUVerified=Number(cpu[1])===metrics.homeCPU;
        }
        if(fresh.includes('96 scalar comparisons passed')||fresh.includes(' pacg '))metrics.scalarVerified=true;
        if(fresh.includes('[Startup] Retrying once'))metrics.startupRetry=true;
        if(fresh.includes('[ARM64] First contact restored normal compilation feedback'))
          metrics.firstContact=true;
        if(process.env.LAB_UI_PREP==='1'&&!metrics.preparedUI)
          metrics.preparedUI=Number(current.match(/\[ARM64\] prepared (\d+) UI library instructions/)?.[1]||0);
        if(fresh.includes('96 half comparisons passed'))metrics.halfVerified=true;
        if(fresh.includes('64 monotonic clock comparisons passed'))metrics.machVerified=true;
        if(fresh.trim())console.log(fresh);
        log=current;
      };
      const checkGPU=async error=>{
        if(error==null)return;
        if(process.env.LAB_RB_TRACE==='1'){
          // Allow other clients to report their requests after a failure,
          // including a rejection during an app launch. Send no more input.
          for(let i=0;i<24;i++){
            await page.waitForTimeout(1000);
            await readLog();
          }
        }
        assert.fail(error||'Unspecified GPU error');
      };
      const start=Date.now();
      while(Date.now()-start<Number(process.env.BOOT_MS||650000)){
        await page.waitForTimeout(900);
        const t=(Date.now()-start)/1000;
        if(host&&!profileBegan&&t>=20){
          await host.start('boot');
          profileBegan=t;
        }
        if(host&&t>=profileBegan+16)await host.stop();
        const data=await page.evaluate(()=>({...document.querySelector('#screen').dataset}));
        await readLog();
        if(panelDeadlineMs&&t*1000>=panelDeadlineMs&&!data.frames&&!log.includes('panel link on'))
          throw Error('Timed out waiting for the guest display service');
        if(singleStart&&panelDeadlineMs&&t*1000>=panelDeadlineMs&&!data.frames)
          throw Error('Timed out waiting for the first presentation after panel link');
        assert.notEqual(await page.innerText('#status'),'Run failed');
        await checkGPU(data.gpuError);
        if(data.power==='off'&&t>=nextWake){await page.click('[data-key="48"]');nextWake=t+12;}
        if(!data.frames)continue;
        if((followRetry||singleStart)&&!metrics.launchesMs){
          const launches=await page.evaluate(()=>window.labTimeline.boots);
          if(singleStart)assert.equal(launches.length,1,'Expected a single start');
          assert.ok(launches?.length===1||launches?.length===2,'Missing launch event');
          assert.equal(data.backend,'WebGPU');
          metrics.launchesMs=launches;
          metrics.firstFrameSeconds=t;
          if(startupOnly||launches.length===1){
            // A first frame never counts as a verified Home Screen.
            if(launches.length===2)assert.ok(metrics.startupRetry,'No cold retry marker');
            metrics.firstFrameOnly=true;
            await page.click('#stop');
            await page.waitForFunction(()=>!document.querySelector('#start').disabled);
            break;
          }
          assert.ok(metrics.startupRetry,'No cold retry marker');
          console.log('Following the recovered guest after two launches',launches);
        }
        if(data.frames!==frames){
          frames=data.frames;
          await page.locator('#screen').screenshot(shot('lab-frame'));
          console.log({t,frames,glass:data.liveGlass});
        }
        if(data.liveGlass)firstGlass??=t;
        const grid=data.liveGlass?await gridState(page):{};
        if(t>=nextSwipe&&data.power!=='off'&&(grid.locked||await stockScreen(page,'lock'))){
          await page.screenshot(shot('lab-lock'));
          await page.locator('#screen').screenshot(shot('lock-frame'));
          console.log('Lock Screen verified, swiping up',t);
          metrics.swipeAt=t;await page.click('#swipe');nextSwipe=t+30;
        }else if(!nextSwipe&&data.power!=='off'&&t-firstGlass>90&&!await stockScreen(page,'home')&&!grid.icons){
          console.log('Timed unlock attempt after live glass',t);
          await page.screenshot(shot('lab-before-swipe'));
          metrics.swipeAt=t;await page.click('#swipe');nextSwipe=t+20;
        }
        const full=!!data.liveGlass&&((grid.icons&&grid.wallpaper)||await stockScreen(page,'home'));
        if(full||(allowGrid&&grid.icons)){
          if(host)await host.stop();
          assert.equal(data.backend,'WebGPU');
          home=true;
          console.log(full?'Home verified':'Icon grid only, wallpaper unverified',t,data.liveGlass);
          await page.screenshot(shot(full?'lab-home':'lab-grid'));
          Object.assign(metrics,{firstGlass,homeAt:t,wallpaper:full,homeFrames:Number(frames)});
          let restoredAt;
          async function checkpointTest(){
            let paused=false;
            await page.waitForTimeout(3000);
            const began=Date.now();
            for(let attempt=0;attempt<5;attempt++){
              await page.click('#snapshot');
              await page.waitForFunction(()=>['saved','running'].includes(document.querySelector('#screen').dataset.checkpoint)||document.querySelector('#status').textContent==='Run failed',null,{timeout:35000});
              await readLog();
              if(await page.getAttribute('#screen','data-checkpoint')==='saved'){paused=true;break;}
              console.log('Snapshot retry',await page.innerText('#status'));
              await page.waitForTimeout(1200);
            }
            assert.ok(paused,'No consistent snapshot');
            metrics.saveMs=Date.now()-began;
            await page.waitForTimeout(1600);
            const at=Date.now();
            await page.click('#snapshot');
            await page.waitForFunction(()=>document.querySelector('#screen').dataset.checkpoint==='running'||document.querySelector('#status').textContent==='Run failed',null,{timeout:30000});
            assert.notEqual(await page.innerText('#status'),'Run failed');
            restoredAt=at;
            metrics.resumePanelMs=Date.now()-at;
            console.log('Checkpoint restored, panel connected after ms',metrics.resumePanelMs);
          }
          async function record(){
            // Read both streams in one browser turn. A new frame between
            // two evaluate calls would pair samples with the wrong update.
            const {trace,...events}=await page.evaluate(()=>({
              framesMs:window.framesMs,inputMs:window.inputMs,trace:window.labTimeline
            }));
            Object.assign(metrics,events);
            if(timeline){
              if(metrics.motion)metrics.movement=measureMotion(trace,metrics);
              assert.ok(trace.frames.length,'Missing guest frame timeline');
              assert.equal(trace.frames.length,events.framesMs.length,'Missing canvas update');
              if(activity)assert.ok(statSync(resolve(captures,'activity.jsonl')).size,'Missing CPU activity');
              if(['sched','near-sched','reasons'].includes(metrics.engine))assert.ok(statSync(resolve(captures,'schedule.jsonl')).size,'Missing scheduling trace');
              if(['stats','pairs','slidestats','xstats','bstats','foldstats','coherestats','cachestats','cache64stats','cache128stats','cache262stats','tier1stats','interpstats','turbostats'].includes(metrics.engine))assert.ok(statSync(resolve(captures,'cpu.jsonl')).size,'Missing kwemu counters');
              writeFileSync(resolve(captures,'timeline.json'),JSON.stringify(trace));
            }
            writeFileSync(resolve(captures,'intermediate.json'),JSON.stringify(metrics,null,2));
          }
          await record();
          if(process.argv.includes('--resume'))await checkpointTest();
          if(process.argv.includes('--clock')||interactions){
            const box=await page.locator('#screen').boundingBox();
            const settleUntil=Date.now()+8000;
            if(full)metrics.fullAt=t;
            while(!metrics.fullAt&&Date.now()<settleUntil){
              await page.waitForTimeout(250);
              const grid=await gridState(page);
              if(grid.icons&&grid.wallpaper)metrics.fullAt=(Date.now()-start)/1000;
            }
            await page.waitForTimeout(Math.max(0,settleUntil-Date.now()));
            await checkGPU(await page.getAttribute('#screen','data-gpu-error'));
            await page.locator('#screen').screenshot(shot('settled-home'));
            metrics.settled=await gridState(page);
            if(host)await host.start('firstClock');
            const before=Date.now();
            await page.mouse.click(box.x+box.width*.615,box.y+box.height*.466);
            let opened=false,checkedRetry=false;
            metrics.clockTaps=1;
            while(Date.now()-before<180000){
              await page.waitForTimeout(30);
              await readLog();
              const status=await page.evaluate(()=>({...document.querySelector('#screen').dataset}));
              await checkGPU(status.gpuError);
              assert.equal(status.backend,'WebGPU');
              assert.notEqual(await page.innerText('#status'),'Run failed');
              if(status.frames===frames&&(Date.now()-before<45000||checkedRetry))continue;
              if(status.frames!==frames){
                frames=status.frames;

                console.log('App frame',frames,status.liveGlass);
              }
              // Retry a visibly unchanged Home Screen once. Retain the
              // original tap time and record both attempts in the report.
              if(!checkedRetry&&Date.now()-before>=45000){
                checkedRetry=true;
                await page.locator('#screen').screenshot(shot('clock-45s'));
                if((await gridState(page)).icons){
                  metrics.clockTaps++;
                  console.log('Clock still on Home after 45s, retrying once');
                  await page.mouse.click(box.x+box.width*.615,box.y+box.height*.466,{delay:100});
                }
              }
              if(await stockScreen(page,'clock')){
                metrics.clockMs=Date.now()-before;
                console.log('Clock verified, elapsed ms',metrics.clockMs);
                await page.screenshot(shot('lab-clock'));opened=true;break;
              }
            }
            await readLog();
            assert(opened,'Clock did not appear');
            if(host)await host.stop();
            await record();
            if(interactions){
              async function timedInput(name,input,ready){
                const firstAfterResume=name==='stopwatch'&&process.argv.includes('--app-resume');
                if(!firstAfterResume)await page.waitForTimeout(2000);
                await checkGPU(await page.getAttribute('#screen','data-gpu-error'));
                let prior,lastCheck=0;
                if(host)await host.start(name);
                const start=Date.now();
                await input();
                while(Date.now()-start<90000){
                  await page.waitForTimeout(30);
                  const data=await page.evaluate(()=>({...document.querySelector('#screen').dataset}));
                  await checkGPU(data.gpuError);
                  assert.equal(data.backend,'WebGPU');
                  assert.notEqual(await page.innerText('#status'),'Run failed');
                  if(Date.now()-lastCheck>5000){
                    lastCheck=Date.now();
                    await readLog();
                    if(lastCheck-start>5000)await page.locator('#screen').screenshot(shot('last-'+name));
                  }
                  if(prior===data.frames)continue;
                  prior=data.frames;
                  if(await ready()){
                    metrics[name+'Ms']=Date.now()-start;
                    if(host)await host.stop();
                    if(firstAfterResume)metrics.resumeToStopwatchMs=Date.now()-restoredAt;
                    console.log(name,'verified, elapsed ms',metrics[name+'Ms']);
                    await page.locator('#screen').screenshot(shot('lab-'+name));
                    await record();
                    await readLog();
                    return;
                  }
                }
                throw Error(name+' did not appear');
              }
              if(process.argv.includes('--app-resume'))await checkpointTest();
              await timedInput('stopwatch',()=>page.mouse.click(box.x+box.width*.605,box.y+box.height*.925),
                ()=>stockScreen(page,'stopwatch'));
              const back=()=>page.click('#swipe');
              const homeVisible=async()=>(await gridState(page)).icons;
              await timedInput('return',back,homeVisible);
              if(process.argv.includes('--cycle-clock')||process.argv.includes('--clock-soak')){
                const soaking=process.argv.includes('--clock-soak');
                const deadline=start+Math.max(800000,Number(process.env.SOAK_MS||0));
                for(let round=1;round<=3||soaking&&Date.now()<deadline;round++){
                  await timedInput('warmClock'+round,()=>page.mouse.click(box.x+box.width*.615,box.y+box.height*.466),
                    async()=>await stockScreen(page,'stopwatch')||await stockScreen(page,'clock'));
                  await timedInput('warmReturn'+round,back,homeVisible);
                  metrics.completedCycles=round;
                  if(soaking&&Date.now()<deadline)await page.waitForTimeout(10000);
                }
                metrics.totalMs=Date.now()-start;
              }
              if(process.argv.includes('--extended')||process.argv.includes('--soak')){
                const tap=(x,y)=>page.mouse.click(box.x+box.width*x,box.y+box.height*y);
                await timedInput('settings',()=>tap(.615,.697),()=>stockScreen(page,'settings'));
                await timedInput('panel',()=>dragScreen(page,[.89,.008],[.89,.70]),()=>stockScreen(page,'panel'));
                await timedInput('dismiss',back,()=>stockScreen(page,'settings'));
                await timedInput('settingsHome',back,homeVisible);
                const deadline=start+(process.argv.includes('--soak')?Math.max(800000,Number(process.env.SOAK_MS||0)):0);
                let round=0;
                do{
                  round++;
                  await timedInput('warmClock'+(round+(metrics.completedCycles||0)),()=>tap(.615,.466),async()=>await stockScreen(page,'stopwatch')||await stockScreen(page,'clock'));
                  await timedInput('clockHome'+round,back,homeVisible);
                  await timedInput('warmSettings'+round,()=>tap(.615,.697),()=>stockScreen(page,'settings'));
                  await timedInput('backHome'+round,back,homeVisible);
                  metrics.completedRounds=round;
                  if(Date.now()<deadline)await page.waitForTimeout(6000);
                }while(Date.now()<deadline);
                metrics.totalMs=Date.now()-start;
              }
            }
          }
          if(drag){
            if(frameMoves){
              metrics.frameMoves=true;
              metrics.iconTracking=2; // Accept active bytes through the last row, including Metal swaps.
            }
            const rates=!sweep?[null]:frameMoves?[0,'display','display',0,'display',0,0,'display']:[0,30,15,20,20,15,30,0];
            if(sweep)metrics.sweepRuns=[];
            for(const [index,rate] of rates.entries()){
              await page.waitForTimeout(3000);
              if(sweep&&index&&frameMoves){
                // A slow guest may still be showing the preceding stroke.
                // Do not change the observation window or count recovery
                // frames as motion. Keep the four-second result separately.
                const deadline=Date.now()+12000;
                while(Date.now()<deadline){
                  const s=await gridState(page);
                  if(s.icons&&s.wallpaper)break;
                  await page.waitForTimeout(500);
                }
              }
              if(sweep&&index&&!(await gridState(page)).icons){
                await page.click('#swipe');
                await page.waitForTimeout(5000);
              }
              const startGrid=await gridState(page);
              assert.ok(startGrid.icons&&(!frameMoves||startGrid.wallpaper),'Drag must begin on Home');
              if(sweep)await page.evaluate(hz=>{window.labApplied=null;window.labRate=hz;},rate);
              metrics.motion=await continuousDrag(page,await page.locator('#screen').boundingBox());
              await page.waitForTimeout(4000);
              // A failed compositor hides the canvas. Report its actual
              // error before Playwright waits for a screenshot.
              await readLog();
              await checkGPU(await page.getAttribute('#screen','data-gpu-error'));
              assert.notEqual(await page.innerText('#status'),'Run failed');
              await page.locator('#screen').screenshot(shot(sweep?'after-drag-'+index:'after-drag'));
              metrics.afterDrag=await gridState(page);
              await readLog();
              assert.notEqual(await page.innerText('#status'),'Run failed');
              await checkGPU(await page.getAttribute('#screen','data-gpu-error'));
              metrics.totalMs=Date.now()-start;
              if(sweep){
                assert.equal(await page.evaluate(()=>window.labApplied),rate,'Movement policy not installed');
                await record();
                console.log('Motion trial',index,rate,metrics.movement.average);
                metrics.sweepRuns.push({rate,motion:metrics.motion,movement:metrics.movement,afterDrag:metrics.afterDrag});
                await record();
              }
            }
          }
          await record();
          // Keep the separate widget-page exercise outside the timed
          // interactions, even if its GPU check fails.
          if(probe420){
            const box=await page.locator('#screen').boundingBox();
            const move=x=>page.mouse.move(box.x+x*box.width,box.y+.78*box.height);
            await page.waitForTimeout(3000);
            await move(.12);await page.mouse.down();
            try{
              for(let i=1;i<=30;i++){
                await move(.12+.78*i/30);await page.waitForTimeout(25);
              }
            }finally{await page.mouse.up();}
            for(let i=0;i<24;i++){
              await page.waitForTimeout(1000);
              await readLog();
              await checkGPU(await page.getAttribute('#screen','data-gpu-error'));
              assert.notEqual(await page.innerText('#status'),'Run failed');
            }
            await page.locator('#screen').screenshot(shot('widget-probe'));
            console.log('Widget probe, texture and conversion observed',!!metrics.planeTexture,!!metrics.planeConversion);
          }
          if(host)await host.close();
          await page.click('#stop');
          await page.waitForFunction(()=>!document.querySelector('#start').disabled);
          break;
        }
      }
      assert.ok(home||metrics.firstFrameOnly,'Timed out waiting for Home and a live system glass draw');
      if(metrics.scalar)assert.ok(metrics.scalarVerified,'Requested ARM64 scalar operations were not installed');
      if(metrics.half)assert.ok(metrics.halfVerified,'Requested ARM64 half operations were not installed');
      if(metrics.mach)assert.ok(metrics.machVerified,'Requested Mach clock was not installed');
      assert.equal(await page.innerText('#status'),'Stopped');
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(stamps(),before);
    if(boot&&process.env.LAB_UI_PREP==='1')assert.ok(metrics.preparedUI>0,'Missing UI preparation');
    if(boot&&process.env.LAB_PHASE==='1')assert.ok(metrics.firstContact,'Missing JIT phase transition');
    if(metrics.homeCPU!==undefined)assert.ok(metrics.homeCPUVerified,'SpringBoard affinity unconfirmed');
    if(boot)writeFileSync(resolve(captures,metrics.firstFrameOnly?'first-frame.json':'times.json'),
      JSON.stringify({...metrics,inputsUnchanged:true},null,2)+'\n');
  }catch(e){
    if(host)await host.stop().catch(()=>{});
    await page.screenshot(shot('failure')).catch(()=>{});
    if(boot){
      const {trace,...terminal}=await page.evaluate(()=>({framesMs:window.framesMs,inputMs:window.inputMs,
        trace:window.labTimeline,lastStatus:{...document.querySelector('#screen').dataset}})).catch(()=>({}));
      if(trace)writeFileSync(resolve(captures,'failure-timeline.json'),JSON.stringify(trace));
      let inputsUnchanged=false;
      try{assert.deepEqual(stamps(),before);inputsUnchanged=true;}catch{/* Preserve the original failure. */}
      writeFileSync(resolve(captures,'failure.json'),JSON.stringify({...metrics,...terminal,inputsUnchanged,reason:e.message},null,2));
    }
    console.error((await page.textContent('#log')).slice(-1500));throw e;
  }
}finally{await browser?.close();server.close();}
