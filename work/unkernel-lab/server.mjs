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
if(![0,256,1024,2048].includes(cache))throw Error('Unsupported module cache');
const telemetry=process.env.LAB_TELEMETRY==='1';
const timeline=process.env.LAB_TIMELINE==='1';
if(timeline&&!telemetry)throw Error('LAB_TIMELINE requires LAB_TELEMETRY');
if(process.env.LAB_SCANOUT==='1'&&!timeline)throw Error('LAB_SCANOUT requires a timing run');
const rows=process.env.LAB_ROWS==='1';
const completions=process.env.LAB_COMPLETIONS==='1';
if(completions&&(rows||visitor))throw Error('LAB_COMPLETIONS needs its own lab relay');
if(process.env.LAB_RENDERBOX==='1'&&visitor)throw Error('LAB_RENDERBOX requires a lab build');
if(process.env.LAB_YCBCR==='1'&&visitor)throw Error('LAB_YCBCR requires a lab build');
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
if(!['stock','base','wide','stats','linear','ring','compact','split','retain','moves','history','pairs','runs','span','slide','slidestats','xlate','xstats','broadcast','bstats','devices','base262','heat','fold','stack','near','remap','spare','guard','sched','near-sched','reasons'].includes(engine))throw Error('Unsupported CPU engine');
if(['sched','near-sched','reasons'].includes(engine)&&(!timeline||visitor))
  throw Error('The scheduler trace requires a local lab timeline');
const counters=['stats','pairs','slidestats','xstats','bstats'].includes(engine);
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
  ...(fast||profile?{'ikernel-system':(guestVersion==='workspace'?'ikernel':'ikernel-0.3.1')+
    (fast?'-fast':'')+(latency?'-latency':'')+(foreground?'-foreground':'')+(scalar?'-scalar':'')+
    (uiPrep?'-ui':'')+(half?'-half':'')+(mach?'-mach':'')+(rbIcons?'-icons':'')+(profile?'-trace':'')+
    (bootMode==='steps'?'-steps':bootWaits?'-waits':'')}:{}),
  kwbox:'kwbox',probe:'p0probe',unkernel:'android.wasm',
  ...(engine==='stock'?{}:{'unkernel-system':'engine-'+engine+'.wasm'}),
  astc:'astc/target/wasm32-unknown-unknown/release/tabphone_astc.wasm',
  vetro:'../Vetro/target/wasm32-unknown-unknown/release/vetro_wasm.wasm',
  kit:completions?'device-completions.tar':rows?'device-rows.tar':'../virtual-metal/build/device.tar', record:'../virtual-metal/device.igdv',
  compiler:(process.env.LAB_RB_AIR==='1'?'tmp/renderbox':mercury?'tmp/mercury':'../metal-bridge')+'/target/wasm32-unknown-unknown/release/tabphone_metal.wasm'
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
  if(![32768,65536,131072,262144].includes(budget))throw Error('Unsupported LAB_JIT_BUDGET');
  const builtBudget=['base262','heat','fold','stack','near','remap','spare','guard','sched','near-sched','reasons'].includes(engine)?262144:65536;
  if(engine!=='stock'&&budget!==builtBudget)throw Error('Local SMP build requires LAB_JIT_BUDGET='+builtBudget);
  const assets=new Map();
  let html=readFileSync(base+'index.html','utf8');
  if(systemCPUs!==4)html=html.replace('four CPU workers',systemCPUs+' CPU workers');
  if(fast){
    html=html.replace('0.3.1 · bd87e21','0.3.1 · ARM64 test');
    if(clockDivisor===1)html=html.replace('value="boot">Experimental system boot','value="boot" selected>System boot · normal clock');
  }
  if(clockDivisor!==1)html=html.replace('value="boot">Experimental system boot','value="boot" selected>System boot · ⅛ speed clock');
  if(standalone)html=visitorPage(html,relay);
  else if(existsSync(base+'ikernel-0.3.1')){
    html=html.replace('value="0.3.1" disabled',guestVersion==='0.3.1'?'value="0.3.1" selected':'value="0.3.1"');
    const alt=guestVersion==='workspace'?'ikernel-0.3.1':'ikernel';
    assets.set('ikernel-alt',readFileSync(base+alt));
  }
  assets.set('',html);
  for(const [name,file] of Object.entries({
      'worker.js':'worker.mjs','web-cpu-entry.js':'vendor/js/web/web-cpu-entry.ts','ui.js':'ui.mjs','client.js':'client.mjs',
      ...(profile||activity?{'sampler.js':'sampler.mjs'}:{}),
      ...(clockDivisor===1?{}:{'diagnostic.js':'worker.mjs'})
  })){
    if(standalone&&name==='client.js')continue;
    const paced=clockDivisor!==1&&(name==='diagnostic.js'||name==='web-cpu-entry.js');
    const bundle=await build({absWorkingDir:base,entryPoints:[file],bundle:true,format:'esm',loader:{'.py':'text'},
      define:{
        LAB_RELAY:String(relay),
        LAB_SMP_BUILD:String(engine!=='stock'),
        LAB_RECOVER:String(recovery),
        LAB_PHASE:String(phased),
        LAB_KW_COUNTERS:String(counters),LAB_KW_PAIRS:String(engine==='pairs'),
        LAB_JIT_V2:String(v2),
        LAB_WORDS:String(process.env.LAB_WORDS==='1'),
        LAB_TIMELINE:String(timeline),LAB_STAMPS:String(timestamps),LAB_CATCHUP:String(catchup),
        LAB_BATCH:String(process.env.LAB_BATCH==='1'),
        LAB_CA_ASYNC:String(process.env.LAB_CA_ASYNC==='1'),
        LAB_PACE:String(process.env.LAB_PACE==='1'),
        LAB_ROWS:String(rows),
        LAB_POOL:String(process.env.LAB_POOL==='1'),
        LAB_PARALLEL_IO:String(process.env.LAB_PARALLEL_IO==='1'),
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
