// SPDX-License-Identifier: AGPL-3.0-only
import {build} from 'esbuild';
import {existsSync,readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createHash,randomBytes} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {adapter} from './adapter.mjs';
import {installMercury} from './mercury/adapter.mjs';
import {visitorPage,visitorAssets} from './visitor.mjs';
import {connectSources} from './public-data.mjs';
export const visitor=process.env.LAB_VISITOR==='1';
export const refresh=Number(process.env.LAB_REFRESH_HZ||15);
if(![15,30,60,120].includes(refresh))throw Error('Unsupported refresh rate');
const cache=Number(process.env.LAB_MODULE_KIB||0);
if(![0,256,1024,2048,4096,8192,16384].includes(cache))throw Error('Unsupported module cache');
const telemetry=process.env.LAB_TELEMETRY==='1';
const timeline=process.env.LAB_TIMELINE==='1';
if(timeline&&!telemetry)throw Error('LAB_TIMELINE requires LAB_TELEMETRY');
if(process.env.LAB_SCANOUT==='1'&&!timeline)throw Error('LAB_SCANOUT requires a timing run');
const rows=process.env.LAB_ROWS==='1';
const completions=process.env.LAB_COMPLETIONS==='1';
const directRam=process.env.LAB_DIRECT_RAM==='1';
const kitV28=process.env.LAB_KIT_V28==='1';
if(completions&&visitor)throw Error('LAB_COMPLETIONS needs its own lab relay');
if(directRam&&(!rows||!completions))throw Error('LAB_DIRECT_RAM requires LAB_ROWS=1 and LAB_COMPLETIONS=1');
if(kitV28&&!directRam)throw Error('LAB_KIT_V28 requires LAB_DIRECT_RAM=1');
const mercury=process.env.LAB_MERCURY==='1';
if(mercury&&visitor)throw Error('LAB_MERCURY requires the experimental lab site');
import {slowClock} from './clock-test.mjs';
const base=fileURLToPath(new URL('.',import.meta.url));
export const guestVersion=process.env.LAB_GUEST_VERSION||'workspace';
if(!['workspace','0.3.1'].includes(guestVersion))throw Error('Unsupported LAB_GUEST_VERSION');
export const systemCPUs=Number(process.env.LAB_CPUS||4);
if(![4,8,12,16].includes(systemCPUs))throw Error('Unsupported LAB_CPUS');
const systemMiB=Number(process.env.LAB_SYSTEM_MIB||3072);
const fast=process.env.LAB_FAST==='1';
const recovery=process.env.LAB_RECOVER==='1';
const phased=process.env.LAB_PHASE==='1';
if(fast&&guestVersion!=='0.3.1')throw Error('LAB_FAST requires Carryseed 0.3.1');
const latency=process.env.LAB_LATENCY==='1';
if(latency&&(!fast||systemCPUs!==8))throw Error('LAB_LATENCY needs the accelerated eight-worker build');
const foreground=process.env.LAB_FOREGROUND==='1';
const forkSafe=process.env.LAB_FORK_SAFE==='1';
if(forkSafe&&!fast)throw Error('LAB_FORK_SAFE requires LAB_FAST=1');
const ikernelV7=process.env.LAB_IKERNEL_V7==='1';
if(ikernelV7&&!fast)throw Error('LAB_IKERNEL_V7 requires LAB_FAST=1');
const ikernelV8=process.env.LAB_IKERNEL_V8==='1';
if(ikernelV8&&!fast)throw Error('LAB_IKERNEL_V8 requires LAB_FAST=1');
const ikernelV12=process.env.LAB_IKERNEL_V12==='1';
if(ikernelV12&&!fast)throw Error('LAB_IKERNEL_V12 requires LAB_FAST=1');
const ikernelV13=process.env.LAB_IKERNEL_V13==='1';
if(ikernelV13&&!fast)throw Error('LAB_IKERNEL_V13 requires LAB_FAST=1');
const ikernelV14=process.env.LAB_IKERNEL_V14==='1';
if(ikernelV14&&!fast)throw Error('LAB_IKERNEL_V14 requires LAB_FAST=1');
const ikernelV15=process.env.LAB_IKERNEL_V15==='1';
if(ikernelV15&&!fast)throw Error('LAB_IKERNEL_V15 requires LAB_FAST=1');
const ikernelV28=process.env.LAB_IKERNEL_V28==='1';
if(ikernelV28&&!fast)throw Error('LAB_IKERNEL_V28 requires LAB_FAST=1');
const ikernelV29=process.env.LAB_IKERNEL_V29==='1';
if(ikernelV29&&!fast)throw Error('LAB_IKERNEL_V29 requires LAB_FAST=1');
const ikernelV30=process.env.LAB_IKERNEL_V30==='1';
if(ikernelV30&&!fast)throw Error('LAB_IKERNEL_V30 requires LAB_FAST=1');
const ikernelV31=process.env.LAB_IKERNEL_V31==='1';
if(ikernelV31&&!fast)throw Error('LAB_IKERNEL_V31 requires LAB_FAST=1');
const lean=Number(process.env.LAB_LEAN||0);
if(![0,1,2].includes(lean))throw Error('Unsupported LAB_LEAN');
const jetsam=process.env.LAB_JETSAM==='1';
const rbIcons=process.env.LAB_RB_ICONS==='1';
if(rbIcons&&(!foreground||process.env.LAB_SCALAR!=='1'||process.env.LAB_RB_AIR!=='1'||process.env.LAB_RENDERBOX!=='1'))
  throw Error('LAB_RB_ICONS needs the foreground scalar guest and the RenderBox compiler');
if(foreground&&(!fast||latency||visitor))throw Error('LAB_FOREGROUND needs the separate fast lab guest without CPU affinity');
const profile=process.env.LAB_PROFILE==='1';
const activity=process.env.LAB_ACTIVITY==='1';
if(process.env.LAB_LOCALITY==='1'&&!activity)throw Error('LAB_LOCALITY requires LAB_ACTIVITY');
if(process.env.LAB_LIBRARIES==='1'&&!activity)throw Error('LAB_LIBRARIES requires LAB_ACTIVITY');
if(process.env.LAB_LEADERS==='1'&&process.env.LAB_LIBRARIES!=='1')throw Error('LAB_LEADERS requires LAB_LIBRARIES');
if(activity&&(!timeline||profile))throw Error('LAB_ACTIVITY requires the timeline without LAB_PROFILE');
const engine=process.env.LAB_ENGINE||'stock';
const bootMode=process.env.LAB_BOOT_WAITS||'0';
if(!['0','1','steps'].includes(bootMode))throw Error('Invalid LAB_BOOT_WAITS');
const bootWaits=bootMode!=='0';
if(bootWaits&&(!foreground||process.env.LAB_SCALAR!=='1'||visitor||recovery||profile||rbIcons||
   ['LAB_MACH','LAB_HALF','LAB_UI_PREP'].some(k=>process.env[k]==='1')))
  throw Error('Boot wait tracing requires one local foreground scalar session');
if(engine==='reasons'&&(process.env.LAB_LEADERS!=='1'||recovery))
  throw Error('JIT diagnostics require leader samples and one continuous session');
if(!['stock','base','wide','stats','linear','ring','compact','split','retain','moves','history','pairs','runs','span','slide','slidestats','xlate','xstats','broadcast','bstats','devices','base262','heat','fold','foldstats','cohere','coherestats','cache','cachestats','slim','slimstats','cache64','cache64stats','cache128','cache128stats','cache262','cache262stats','tier1','tier1stats','interp','interpstats','turbo','turbostats','v3isa','v3isastats','v3isadev','v3asid','v3asid4','v3asidstats','v3asiddev','v4fp16','v4chain','v4asid2','v4','v5','v5dev','v5stats','v6','v6dev','v6stats','v7','v7dev','v7stats','v8','v8dev','v8stats','v9','v9dev','v9stats','v10','v10dev','v10stats','v11','v11dev','v11stats','v12','v12dev','v12stats','v13','v13dev','v13stats','v14','v14dev','v14stats','v15','v15dev','v15stats','v16','v16dev','v16stats','v17','v17dev','v17stats','v18','v18dev','v18stats','v19','v19dev','v19stats','v20','v20dev','v20stats','v21','v21dev','v21stats','v22','v22dev','v22stats','v23','v23dev','v23stats','v24','v24dev','v24stats','v25','v25dev','v25stats','v26','v26dev','v26stats','v27','v27dev','v27stats','v29','v29dev','v29stats','v30','v30dev','v30stats','v31','v31dev','v31stats','stack','near','remap','spare','guard','sched','near-sched','reasons'].includes(engine))throw Error('Unsupported CPU engine');
if(['sched','near-sched','reasons'].includes(engine)&&(!timeline||visitor))
  throw Error('The scheduler trace requires a local lab timeline');
const counters=['stats','pairs','slidestats','xstats','bstats','foldstats','coherestats','cachestats','slimstats','cache64stats','cache128stats','cache262stats','tier1stats','interpstats','turbostats','v3isastats','v3asidstats','v5stats','v6stats','v7stats','v8stats','v9stats','v10stats','v11stats','v12stats','v13stats','v14stats','v15stats','v16stats','v17stats','v18stats','v19stats','v20stats','v21stats','v22stats','v23stats','v24stats','v25stats','v26stats','v27stats','v29stats','v30stats','v31stats'].includes(engine);
if(counters&&!telemetry)throw Error('The instrumented CPU engines require LAB_TELEMETRY=1');
const scalar=process.env.LAB_SCALAR==='1';
const uiPrep=process.env.LAB_UI_PREP==='1';
if(uiPrep&&(!scalar||visitor))throw Error('LAB_UI_PREP needs the scalar lab build');
const half=process.env.LAB_HALF==='1';
const mach=process.env.LAB_MACH==='1';
if(mach&&!fast)throw Error('LAB_MACH requires the accelerated guest');
if(half&&!fast)throw Error('LAB_HALF requires the accelerated guest');
if(scalar&&!fast)throw Error('LAB_SCALAR requires the accelerated guest');
const clockDivisor=Number(process.env.LAB_CLOCK_DIVISOR||1);
if(process.env.LAB_QUICK_RETRY==='1'&&(!recovery||!foreground||!telemetry||systemCPUs!==16||
    process.env.LAB_START_WATCH==='1'||process.env.LAB_LIBRARIES==='1'||activity||profile))
  throw Error('LAB_QUICK_RETRY needs recovery and telemetry on the 16-worker foreground build without startup probes or CPU profiles');
if(process.env.LAB_HOME_CPU!==undefined&&(!/^(?:[0-9]|1[0-5])$/.test(process.env.LAB_HOME_CPU)||
    !foreground||!timeline||systemCPUs!==16||clockDivisor!==1||recovery||visitor||
    process.env.LAB_START_WATCH==='1'||!['fold','sched'].includes(engine)))
  throw Error('LAB_HOME_CPU needs a CPU number from 0 to 15 and the local 16-worker foreground fold or sched trial at normal speed without startup probes or retries');
if(recovery&&(!fast||visitor||clockDivisor!==1))
  throw Error('LAB_RECOVER needs the fast lab guest with a normal clock');
const timestamps=process.env.LAB_STAMPS==='1';
const motionRate=Number(process.env.LAB_DRAG_HZ||0);
if(![0,15,20,30].includes(motionRate)||motionRate&&(!timestamps||process.env.LAB_SCANOUT!=='1'))
  throw Error('LAB_DRAG_HZ accepts 15, 20 or 30 with LAB_STAMPS and LAB_SCANOUT');
if(process.env.LAB_SWEEP==='1'&&(motionRate||!timestamps||process.env.LAB_SCANOUT!=='1'))
  throw Error('LAB_SWEEP requires scanout and timestamps without a fixed motion policy');
if(process.env.LAB_FRAME_MOVES==='1'&&(motionRate||!timestamps||process.env.LAB_SCANOUT!=='1'))
  throw Error('LAB_FRAME_MOVES requires scanout and timestamps without a fixed motion policy');
const catchup=process.env.LAB_CATCHUP==='1';
if(catchup&&!timestamps)throw Error('LAB_CATCHUP requires LAB_STAMPS');
if(timestamps&&(!fast||!timeline||clockDivisor!==1))throw Error('LAB_STAMPS needs fast 0.3.1, a normal clock and the input timeline');
if(visitor&&(!fast||clockDivisor!==1||profile||activity||telemetry))
  throw Error('LAB_VISITOR requires LAB_FAST=1 at normal speed with diagnostics off');
if(![1,8].includes(clockDivisor))throw Error('Unsupported LAB_CLOCK_DIVISOR');
if(![3072,3840].includes(systemMiB))throw Error('Unsupported LAB_SYSTEM_MIB');
export const paths={
  foundation:'foundation',ikernel:guestVersion==='workspace'?'ikernel':'ikernel-0.3.1',
  ...(ikernelV31?{'ikernel-system':'ikernel-0.3.1-v31'}:ikernelV30?{'ikernel-system':'ikernel-0.3.1-v30'}:ikernelV29?{'ikernel-system':'ikernel-0.3.1-v29'}:ikernelV28?{'ikernel-system':'ikernel-0.3.1-v28'}:ikernelV15?{'ikernel-system':'ikernel-0.3.1-v15'}:ikernelV14?{'ikernel-system':'ikernel-0.3.1-v14'}:ikernelV13?{'ikernel-system':'ikernel-0.3.1-v13'}:ikernelV12?{'ikernel-system':'ikernel-0.3.1-v12'}:ikernelV8?{'ikernel-system':'ikernel-0.3.1-v8'}:ikernelV7?{'ikernel-system':'ikernel-0.3.1-v7'}:fast||profile?{'ikernel-system':(guestVersion==='workspace'?'ikernel':'ikernel-0.3.1')+
    (fast?'-fast':'')+(latency?'-latency':'')+(foreground?'-foreground':'')+(scalar?'-scalar':'')+
    (uiPrep?'-ui':'')+(half?'-half':'')+(mach?'-mach':'')+(rbIcons?'-icons':'')+(forkSafe?'-forksafe':'')+(profile?'-trace':'')+
    (bootMode==='steps'?'-steps':bootWaits?'-waits':'')}:{}),
  kwbox:'kwbox',probe:'p0probe',unkernel:'android.wasm',
  ...(engine==='stock'?{}:{'unkernel-system':'engine-'+engine+'.wasm'}),
  astc:'astc/target/wasm32-unknown-unknown/release/tabphone_astc.wasm',
  lz4:'lz4.wasm',
  ...(process.env.LAB_OFFVCPU_EMIT==='1'?(existsSync(base+'jit-emitter-'+engine+'.wasm')?{'jit-emitter':'jit-emitter-'+engine+'.wasm'}:existsSync(base+'jit-emitter.wasm')?{'jit-emitter':'jit-emitter.wasm'}:{}):{}),
  vetro:'../Vetro/target/wasm32-unknown-unknown/release/vetro_wasm.wasm',
  kit:kitV28?'device-v28.tar':directRam?'device-v8.tar':completions&&rows?'device-both.tar':completions?'device-completions.tar':rows?'device-rows.tar':'../virtual-metal/build/device.tar', record:'../virtual-metal/device.igdv',
  compiler:(mercury?'tmp/mercury':'../metal-bridge')+'/target/wasm32-unknown-unknown/release/tabphone_metal.wasm'
};
export const jitBudget=Number(process.env.LAB_JIT_BUDGET||131072);
export const headers={
  'Cross-Origin-Opener-Policy':'same-origin',
  'Cross-Origin-Embedder-Policy':'require-corp',
  'Cross-Origin-Resource-Policy':'same-origin',
  'Cache-Control':'no-cache',
  'Content-Security-Policy':`default-src 'self'; connect-src 'self' ${connectSources}; script-src 'self' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'`
};
export async function bundle({budget=jitBudget,v2=process.env.LAB_JIT_V2==='1',relay=false}={}){
  const standalone=visitor||relay;
  if(phased&&(!fast||!telemetry||visitor||clockDivisor!==1||budget!==65536||engine!=='stock'))
    throw Error('LAB_PHASE needs the fast 65536 stock lab guest, telemetry and a normal clock');
  if(![16384,32768,65536,131072,262144].includes(budget))throw Error('Unsupported LAB_JIT_BUDGET');
  const builtBudget=['tier1','tier1stats'].includes(engine)?32768:['cache128','cache128stats'].includes(engine)?131072:['base262','heat','fold','foldstats','cohere','coherestats','cache','cachestats','slim','slimstats','cache262','cache262stats','interp','interpstats','v3isa','v3isastats','v3isadev','v3asid','v3asid4','v3asidstats','v3asiddev','v4fp16','v4chain','v4asid2','v4','v5','v5dev','v5stats','v6','v6dev','v6stats','v7','v7dev','v7stats','v8','v8dev','v8stats','v9','v9dev','v9stats','v10','v10dev','v10stats','v11','v11dev','v11stats','v12','v12dev','v12stats','v13','v13dev','v13stats','v14','v14dev','v14stats','v15','v15dev','v15stats','v16','v16dev','v16stats','v17','v17dev','v17stats','v18','v18dev','v18stats','v19','v19dev','v19stats','v20','v20dev','v20stats','v21','v21dev','v21stats','v22','v22dev','v22stats','v23','v23dev','v23stats','v24','v24dev','v24stats','v25','v25dev','v25stats','v26','v26dev','v26stats','v27','v27dev','v27stats','v29','v29dev','v29stats','v30','v30dev','v30stats','v31','v31dev','v31stats','stack','near','remap','spare','guard','sched','near-sched','reasons'].includes(engine)?262144:65536;
  if(engine!=='stock'&&budget!==builtBudget)throw Error('Local SMP build requires LAB_JIT_BUDGET='+builtBudget);
  const assets=new Map();
  let html=readFileSync(base+'index.html','utf8');
  if(systemCPUs!==4)html=html.replace('four CPU workers',systemCPUs+' CPU workers');
  if(fast){
    html=html.replace('0.3.1 · bd87e21','0.3.1 · ARM64 test');
    if(clockDivisor===1)html=html.replace('value="boot">Experimental system boot','value="boot" selected>System boot · normal clock');
  }
  if(clockDivisor!==1)html=html.replace('value="boot">Experimental system boot','value="boot" selected>System boot · ⅛ speed clock');
  const version=process.env.LAB_VERSION||'v30';
  if(standalone)html=visitorPage(html,relay,version);
  else{
    html=html.replace(/<span id="appVersion" class="ver">[^<]*<\/span>/,`<span id="appVersion" class="ver">${version}</span>`);
    if(existsSync(base+'ikernel-0.3.1')){
      html=html.replace('value="0.3.1" disabled',guestVersion==='0.3.1'?'value="0.3.1" selected':'value="0.3.1"');
      const alt=guestVersion==='workspace'?'ikernel-0.3.1':'ikernel';
      assets.set('ikernel-alt',readFileSync(base+alt));
    }
  }
  assets.set('',html);
  for(const [name,file] of Object.entries({
      'worker.js':'worker.mjs','web-cpu-entry.js':'vendor/js/web/web-cpu-entry.ts','ui.js':'ui.mjs','client.js':'client.mjs',
      ...(process.env.LAB_IO_POOL==='1'?{'io-worker.js':'io-worker.mjs'}:{}),
      ...(process.env.LAB_OPFS_CKPT==='1'?{'ckpt-worker.js':'ckpt-worker.mjs'}:{}),
      ...(process.env.LAB_AUDIO==='1'?{'audio-worklet.js':'audio-worklet.mjs'}:{}),
      ...(process.env.LAB_ASYNC_JIT==='1'||process.env.LAB_OPFS_JIT==='1'?{'jit-worker.js':'jit-worker.mjs'}:{}),
      ...(profile||activity?{'sampler.js':'sampler.mjs'}:{}),
      ...(clockDivisor===1?{}:{'diagnostic.js':'worker.mjs'})
  })){
    if(standalone&&name==='client.js')continue;
    const paced=clockDivisor!==1&&(name==='diagnostic.js'||name==='web-cpu-entry.js');
    const bundle=await build({absWorkingDir:base,entryPoints:[file],bundle:true,format:'esm',loader:{'.py':'text'},
      define:{
        LAB_RELAY:String(relay),
        LAB_ENGINE:JSON.stringify(engine),
        LAB_SMP_BUILD:String(engine!=='stock'),
        LAB_RECOVER:String(recovery),
        LAB_PHASE:String(phased),
        LAB_KW_COUNTERS:String(counters),LAB_KW_PAIRS:String(engine==='pairs'),
        LAB_JIT_V2:String(v2),
        LAB_WORDS:String(process.env.LAB_WORDS==='1'),
        LAB_TIMELINE:String(timeline),LAB_LOG_FRAMES:String(process.env.LAB_LOG_FRAMES==='1'),LAB_STAMPS:String(timestamps),LAB_CATCHUP:String(catchup),
        LAB_BATCH:String(process.env.LAB_BATCH==='1'),
        LAB_CA_ASYNC:String(process.env.LAB_CA_ASYNC==='1'),
        LAB_PACE:String(process.env.LAB_PACE==='1'),
        LAB_FRAME_PACING:String(process.env.LAB_FRAME_PACING==='1'),
        LAB_ROWS:String(rows),
        LAB_DIRECT_RAM:String(directRam),
        LAB_BOOT_MANIFEST:String(process.env.LAB_BOOT_MANIFEST==='1'),
        LAB_WEBCODECS_VIDEO:String(process.env.LAB_WEBCODECS_VIDEO==='1'),
        LAB_POOL:String(process.env.LAB_POOL==='1'),
        LAB_PARALLEL_IO:String(process.env.LAB_PARALLEL_IO==='1'),
        LAB_ADAPTIVE_IO:String(process.env.LAB_ADAPTIVE_IO==='1'),
        LAB_IO_POOL:String(process.env.LAB_IO_POOL==='1'),
        LAB_IO_WORKERS:String(Number(process.env.LAB_IO_WORKERS||4)),
        LAB_IO_HYBRID:String(process.env.LAB_IO_HYBRID==='1'),
        LAB_IO_DEMAND_FIRST:String(process.env.LAB_IO_DEMAND_FIRST==='1'),
        LAB_OPFS_CACHE:String(process.env.LAB_OPFS_CACHE==='1'),
        LAB_OPFS_CKPT:String(process.env.LAB_OPFS_CKPT==='1'),
        LAB_SNAPSHOT_ONECOPY:String(process.env.LAB_SNAPSHOT_ONECOPY==='1'),
        LAB_OPFS_OVERLAY:String(process.env.LAB_OPFS_OVERLAY==='1'),
        LAB_OPFS_SHADERS:String(process.env.LAB_OPFS_SHADERS==='1'),
        LAB_OPFS_PIPELINES:String(process.env.LAB_OPFS_PIPELINES==='1'),
        LAB_ASYNC_PIPELINE:String(process.env.LAB_ASYNC_PIPELINE==='1'),
        LAB_FAST_DISPLAY_WAKE:String(process.env.LAB_FAST_DISPLAY_WAKE==='1'),
        LAB_VSYNC_PRESENT:String(process.env.LAB_VSYNC_PRESENT==='1'),
        LAB_OPFS_JIT:String(process.env.LAB_OPFS_JIT==='1'),
        LAB_ASYNC_JIT:String(process.env.LAB_ASYNC_JIT==='1'),
        LAB_SUPER_MERGE:String(process.env.LAB_SUPER_MERGE!=='0'),
        LAB_PROACTIVE_CLUSTER:String(process.env.LAB_PROACTIVE_CLUSTER==='1'),
        LAB_OFFTHREAD_WARM:String(process.env.LAB_OFFTHREAD_WARM!=='0'),
        LAB_BOOT_SUPER_MS:String(Number(process.env.LAB_BOOT_SUPER_MS??4)),
        LAB_POST_SUPER_MS:String(Number(process.env.LAB_POST_SUPER_MS??0)),
        LAB_POST_HI_CONC:String(Number(process.env.LAB_POST_HI_CONC??8)),
        LAB_LO_TOUCH_PAUSE:String(process.env.LAB_LO_TOUCH_PAUSE==='1'),
        LAB_SUPER_BACKPRESSURE:String(process.env.LAB_SUPER_BACKPRESSURE==='1'),
        LAB_SKIP_ASYNC_WARM:String(process.env.LAB_SKIP_ASYNC_WARM==='1'),
        LAB_LIVE_SUPERPACK:JSON.stringify(process.env.LAB_LIVE_SUPERPACK??'1'),
        LAB_LIVE_SUPERPACK_N:String(Number(process.env.LAB_LIVE_SUPERPACK_N??16)),
        LAB_LIVE_SUPERPACK_STABLE_MS:String(Number(process.env.LAB_LIVE_SUPERPACK_STABLE_MS??1500)),
        LAB_LIVE_PACK_GRACE_MS:String(Number(process.env.LAB_LIVE_PACK_GRACE_MS??0)),
        LAB_LIVE_PACK_QUIET_MS:String(Number(process.env.LAB_LIVE_PACK_QUIET_MS??0)),
        LAB_LIVE_PACK_PACE_MS:String(Number(process.env.LAB_LIVE_PACK_PACE_MS??0)),
        LAB_LIVE_PACK_POSTBOOT_ONLY:String(process.env.LAB_LIVE_PACK_POSTBOOT_ONLY==='1'),
        LAB_TURBOFAN_PRETIER:String(process.env.LAB_TURBOFAN_PRETIER!=='0'),
        LAB_TURBOFAN_CALLS:String(Number(process.env.LAB_TURBOFAN_CALLS??12000)),
        LAB_TURBOFAN_BUDGET_MS:String(Number(process.env.LAB_TURBOFAN_BUDGET_MS??4)),
        LAB_TURBOFAN_PACE_MS:String(Number(process.env.LAB_TURBOFAN_PACE_MS??0)),
        LAB_TF_BEFORE_INSTALL:String(process.env.LAB_TF_BEFORE_INSTALL==='1'),
        LAB_TF_INSTALL_CAP_MS:String(Number(process.env.LAB_TF_INSTALL_CAP_MS??50)),
        LAB_TF_FRESH_CAP_MS:String(Number(process.env.LAB_TF_FRESH_CAP_MS??process.env.LAB_TF_INSTALL_CAP_MS??50)),
        LAB_TF_ACTIVE_TIERUP:String(process.env.LAB_TF_ACTIVE_TIERUP==='1'),
        LAB_TF_ACTIVE_BUDGET_MS:String(Number(process.env.LAB_TF_ACTIVE_BUDGET_MS??3)),
        LAB_TF_ACTIVE_PACE_MS:String(Number(process.env.LAB_TF_ACTIVE_PACE_MS??8)),
        LAB_TF_UI_WAIT:String(process.env.LAB_TF_UI_WAIT==='1'),
        LAB_TF_UI_CAP_MS:String(Number(process.env.LAB_TF_UI_CAP_MS??20)),
        LAB_TF_UI_CALLS:String(Number(process.env.LAB_TF_UI_CALLS??3000)),
        LAB_TF_UI_SLICE_MS:String(Number(process.env.LAB_TF_UI_SLICE_MS??4)),
        LAB_MODULE_COLORING:String(process.env.LAB_MODULE_COLORING==='1'),
        LAB_MODULE_COLOR_MOD:String(Number(process.env.LAB_MODULE_COLOR_MOD??64)),
        LAB_MODULE_COLOR_UI_ONLY:String(process.env.LAB_MODULE_COLOR_UI_ONLY==='1'),
        LAB_MODULE_COLOR_MAX_MERGE:String(Number(process.env.LAB_MODULE_COLOR_MAX_MERGE??4)),
        LAB_BG_BOOT_SKIP_COMPILE:String(process.env.LAB_BG_BOOT_SKIP_COMPILE==='1'),
        LAB_JIT_FG_PRIO:String(process.env.LAB_JIT_FG_PRIO==='1'),
        LAB_OPFS_FG_DEFER:String(process.env.LAB_OPFS_FG_DEFER==='1'),
        LAB_OPFS_JIT_PROFILE:String(process.env.LAB_OPFS_JIT_PROFILE==='1'),
        LAB_JIT_SEED_MIGRATE:String(process.env.LAB_JIT_SEED_MIGRATE!=='0'),
        LAB_INPUT_COALESCE_MS:String(Number(process.env.LAB_INPUT_COALESCE_MS??8)),
        LAB_REVERSAL_FLUSH:String(process.env.LAB_REVERSAL_FLUSH!=='0'),
        LAB_TOUCH_PHASE_STEER:String(process.env.LAB_TOUCH_PHASE_STEER==='1'),
        LAB_DIRECT_PRESENT_FAST:String(process.env.LAB_DIRECT_PRESENT_FAST==='1'),
        LAB_METAL_BATCH_FENCES:String(process.env.LAB_METAL_BATCH_FENCES==='1'),
        LAB_METAL_FAST_SHADOW:String(process.env.LAB_METAL_FAST_SHADOW==='1'),
        LAB_METAL_OVERDRAW_CULL:String(process.env.LAB_METAL_OVERDRAW_CULL==='1'),
        LAB_METAL_TIMING:String(process.env.LAB_METAL_TIMING==='1'),
        LAB_IKERNEL_V31:String(ikernelV31),
        LAB_LEAN:String(lean),
        LAB_JETSAM:String(jetsam),
        LAB_INSTANT_REENTER:String(process.env.LAB_INSTANT_REENTER==='1'),
        LAB_JIT_DEDUP:String(process.env.LAB_JIT_DEDUP!=='0'),
        LAB_ASYNC_JIT_MIN:String(Number(process.env.LAB_ASYNC_JIT_MIN??2048)),
        LAB_ASYNC_JIT_TOUCH_MIN:String(Number(process.env.LAB_ASYNC_JIT_TOUCH_MIN??0)),
        LAB_JIT_WORKERS:String(Number(process.env.LAB_JIT_WORKERS??0)),
        LAB_JIT_BOOT_THRESH:String(Number(process.env.LAB_JIT_BOOT_THRESH??0)),
        LAB_JIT_UI_THRESH:String(Number(process.env.LAB_JIT_UI_THRESH??0)),
        LAB_JIT_IDLE_THRESH:String(Number(process.env.LAB_JIT_IDLE_THRESH??0)),
        LAB_JIT_UI_AT_PANEL:String(process.env.LAB_JIT_UI_AT_PANEL==='1'),
        LAB_JIT_WAKE:String(process.env.LAB_JIT_WAKE==='1'),
        LAB_EVENT_YIELD:String(process.env.LAB_EVENT_YIELD==='1'),
        LAB_OFFVCPU_EMIT:String(process.env.LAB_OFFVCPU_EMIT==='1'),
        LAB_PAGE_HEAT_THRESH:String(Number(process.env.LAB_PAGE_HEAT_THRESH??0)),
        LAB_TOUCH_YIELD_US:String(Number(process.env.LAB_TOUCH_YIELD_US??6000)),
        LAB_ANIM_YIELD_US:String(Number(process.env.LAB_ANIM_YIELD_US??0)),
        LAB_CPU0_YIELD_US:String(Number(process.env.LAB_CPU0_YIELD_US??1000)),
        LAB_CPU0_IDLE_YIELD_US:String(Number(process.env.LAB_CPU0_IDLE_YIELD_US??4000)),
        LAB_BG_YIELD_US:String(Number(process.env.LAB_BG_YIELD_US??20000)),
        LAB_RENDERBOX:String(process.env.LAB_RENDERBOX==='1'),
        LAB_RB_TRACE:String(process.env.LAB_RB_TRACE==='1'),
        LAB_RB_ICONS:String(rbIcons),
        LAB_TOUCH_SCHED:String(process.env.LAB_TOUCH_SCHED==='1'),
        LAB_AUDIO:String(process.env.LAB_AUDIO==='1'),
        LAB_ADAPTIVE_HOST:String(process.env.LAB_ADAPTIVE_HOST==='1'),
        LAB_GPU_RESIDENT:String(process.env.LAB_GPU_RESIDENT==='1'),
        LAB_READ_AHEAD:String(process.env.LAB_READ_AHEAD==='1'),
        LAB_SHARE:String(process.env.LAB_SHARE==='1'),
        LAB_LATENCY:String(latency),
        LAB_ASYNC:String(process.env.LAB_ASYNC==='1'),
        LAB_REDUCED:String(process.env.LAB_REDUCED==='1'),
        LAB_REFRESH:String(refresh),LAB_TELEMETRY:String(telemetry),LAB_MODULE_KIB:String(cache),
        LAB_CPUS:String(systemCPUs),LAB_FAST:String(fast),LAB_JIT_BUDGET:String(budget),
        LAB_ACTIVITY:String(activity),LAB_PROFILE:String(profile),LAB_SYSTEM_MIB:String(systemMiB),
        LAB_DIAGNOSTIC:String(clockDivisor!==1),LAB_INPUT_SCALE:String(paced?clockDivisor:1)
      },
      plugins:[...(mercury?[{name:'mercury',setup:installMercury}]:[]),adapter,...(paced?[slowClock(clockDivisor)]:[])],
      external:['node:*'],write:false,logLevel:'error'});
    assets.set(name,bundle.outputFiles[0].contents);
  }
  const hashes={};
  for(const [key,file] of Object.entries(standalone?visitorAssets(paths,engine!=='stock'):paths)){
    const bytes=readFileSync(base+file);
    assets.set(key,bytes);
    hashes[key]=createHash('sha256').update(bytes).digest('hex');
  }
  if((engine==='stock'||!standalone)&&hashes.unkernel!=='0433c03a3d55a6357aaedfffe247c34807026c90a97af46254509e02863c02cc')
    throw Error('Unexpected Wasmdroid kernel hash');
  if(engine!=='stock'){
    const expected=readFileSync(base+paths['unkernel-system']+'.sha256','utf8').trim();
    if(hashes['unkernel-system']!==expected)throw Error('Local SMP build digest mismatch');
    if(!WebAssembly.validate(assets.get('unkernel-system')))throw Error('Invalid local SMP kernel');
    if(['sched','near-sched','reasons'].includes(engine)){
      const kernel=await WebAssembly.compile(assets.get('unkernel-system'));
      if(!WebAssembly.Module.exports(kernel).some(e=>e.name==='tp_dispatch'&&e.kind==='global'))
        throw Error('Missing scheduling trace');
    }
    if(counters){
      const kernel=await WebAssembly.compile(assets.get('unkernel-system'));
      const names=WebAssembly.Module.exports(kernel).map(e=>e.name);
      if(!['kw_debug_stats','kw_debug_cpu_of_jit_buf'].every(name=>names.includes(name)))
        throw Error('Missing kwemu instrumentation');
    }
  }
  return {assets,hashes};
}
export async function serve(options){
  const {assets,hashes}=await bundle(options);
  const prefix='/'+randomBytes(16).toString('hex')+'/';
  const server=createServer((req,res)=>{
    const name=req.url.slice(prefix.length);
    if(req.method!=='GET'||req.headers.host!=='127.0.0.1:'+server.address().port||
       !req.url.startsWith(prefix)||!assets.has(name)){res.writeHead(404);res.end();return;}
    for(const [key,value] of Object.entries(headers))res.setHeader(key,value);
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type',!name?'text/html; charset=utf-8':/\.(ts|js)$/.test(name)?'application/javascript':'application/octet-stream');
    res.end(assets.get(name));
  });
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
  return {server,url:'http://127.0.0.1:'+server.address().port+prefix,hashes};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const {url}=await serve();
  console.log('Tabphone Lab\n'+url+'\nPress Control-C to stop the local server.');
  if(process.argv.includes('--open'))spawn('open',['-a','Google Chrome',url]);
}
