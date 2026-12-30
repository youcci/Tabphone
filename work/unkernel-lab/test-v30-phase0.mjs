// SPDX-License-Identifier: AGPL-3.0-only
// Node fixtures only. KWEMU_SOURCE can point to a pristine vendor checkout.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import {createFrameTrace,frameWriter,frameSnapshot,traceMetal,compilerTraceListener,
  firstExecution,jitSnapshots,summarizeGaps} from './frame-trace.mjs';
import {benchOptions,diagnostics,guestSummary,jitTraceBundle,phaseBundle,phaseSnapshot,phaseDelta,profileBundle,
  stallGaps,stallMetrics,statsBundle,symbolAt,v30Stats,v30Delta,visualSummary} from './bench-fps-v30.mjs';

const here = fileURLToPath(new URL('.',import.meta.url));
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(),'tabphone-v30-test-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('gap threshold defaults to 33 ms and preserves the v29 CLI',() => {
  const opts = benchOptions(['--stall-profile','--warm-opfs','--gesture-matrix','--probe-home-x','--intra-period-ms=2600']);
  assert.ok(opts.stallProfile && opts.frameTrace && opts.warmOpfs && opts.gestureMatrix && opts.probeHomeX);
  assert.equal(opts.gapMs,33);
  assert.equal(opts.intraPeriodMs,2600);
  assert.equal(benchOptions(['--instant-boot','--frame-trace','--gap-ms=16.5']).gapMs,16.5);
  assert.equal(benchOptions([],{LAB_STALL_PROFILE:'1',LAB_GAP_MS:'45'}).gapMs,45);
  assert.equal(benchOptions().frameTrace,false);
  for (const bad of ['','0','-1','NaN','Infinity','33ms']) assert.throws(() => benchOptions(['--gap-ms='+bad]));
  assert.throws(() => benchOptions(['--gap-ms=33','--gap-ms=40']));
  assert.throws(() => benchOptions(['--warm-opfs','--instant-boot']),/separately/);
  assert.throws(() => benchOptions(['--other']),/Unknown/);
});

test('appended ring IDs preserve existing events and carry distinct durations and long waits',() => {
  const ring = createFrameTrace(16), write = frameWriter(ring);
  assert.equal(ring.kinds['jit.install'],15);
  write('jit.emit',3,41,9,1,640);
  write('jit.compile',3,41,9,4,8);
  write('jit.install',3,41,9,8,7,2);
  write('jit.firstExec',3,41,9,5);
  write('reenter.doorbell',12);
  write('reenter.park',31);
  write('swap.wait',32.99,0,9,0);
  write('swap.wait',33,1,10,1);
  const {events} = frameSnapshot(ring);
  assert.deepEqual(events.map(e => e.kind),['jit.emit','jit.compile','jit.install','jit.firstExec',
    'reenter.doorbell','reenter.park','swap.wait','swap.wait']);
  assert.deepEqual(events.slice(0,4).map(e => e.durationMs ?? e.sinceInstallMs),[1,4,2,5]);
  assert.equal(events[2].installed,7);
  assert.deepEqual(events.slice(-2).map(e => e.longWait),[false,true]);
  const device = {gpu:{queue:{submit(){}}},profile:{}};
  traceMetal(device,write);
  const send = device.frameTrace.write;
  send('displayWait.add',1,21,80,40n,30n);
  send('displayWait.add',2,22,80,40n,30n);
  send('displayWait.complete',2,22,0,40n,31n);
  send('displayWait.complete',1,21,1,40n,40n);
  assert.deepEqual(frameSnapshot(ring).events.slice(8).filter(e => e.kind==='swap.wait')
    .map(e => [e.slot,e.surface,e.signaled]),[[2,22,0],[1,21,1]]);
});

test('first execution restores the original typed table slot and ignores warm and superseded calls',() => {
  const mod = new WebAssembly.Module(Uint8Array.of(0,97,115,109,1,0,0,0,
    1,9,1,96,4,126,126,126,126,1,126,3,2,1,0,7,5,1,1,102,0,0,10,6,1,4,0,32,0,11));
  const {f} = new WebAssembly.Instance(mod).exports;
  const table = new WebAssembly.Table({initial:3,element:'anyfunc'});
  const calls = [];
  const wrap = gen => firstExecution(table,2,f,7,gen,(...args) => calls.push(args));
  assert.equal(firstExecution(table,2,f,7,3,null),f);
  const stale = wrap(1), live = wrap(2);
  table.set(2,live);
  assert.equal(stale(1n,7n,0n,0n),1n);
  assert.equal(live(2n,0n,0n,0n),2n);
  assert.equal(table.get(2),live);
  assert.equal(live(3n,7n,0n,0n),3n);
  assert.equal(table.get(2),f);
  assert.equal(table.get(2)(4n,7n,0n,0n),4n);
  assert.deepEqual(calls.map(c => c.slice(0,4)),[['jit.firstExec',7,2,2]]);
});

test('generated synchronous worker traces V8 only on a miss and first use on every new install',() => {
  const ring = createFrameTrace();
  const bytes = Uint8Array.of(0,97,115,109,1,0,0,0,
    1,9,1,96,4,126,126,126,126,1,126,3,2,1,0,7,5,1,1,102,0,0,10,6,1,4,0,32,0,11);
  const source = `
var cpu, cached;
function monitor(modules,id){cpu=id;}
function compile(bytes, owned = false) {
  if (cached) return cached;
  const module = new WebAssembly.Module(bytes);
  return cached=module;
}
function attach(init) {
  monitor(init.modules, init.cpu, init.jitPort);
}
function install(view,table2,slot) {
  const mem = view;
  const module = mem.buffer instanceof ArrayBuffer ? compile(view) : compile(view.slice(), true);
  const f = new WebAssembly.Instance(module).exports.f;
  f(0n,0n,0n,0n);
  const idx = slot;
  table2.set(idx, f);
  return table2.get(idx)(47n,3n,0n,0n);
}`;
  const sandbox = {performance,WebAssembly,ArrayBuffer};
  runInNewContext(jitTraceBundle(source,true),sandbox);
  sandbox.attach({modules:{frameTrace:ring},cpu:3});
  const table = new WebAssembly.Table({initial:4,element:'anyfunc'});
  for (const slot of [1,2]) assert.equal(sandbox.install(bytes,table,slot),47n);
  const {events} = frameSnapshot(ring);
  assert.deepEqual(events.map(e => e.kind),['jit.emit','jit.request','jit.compile','jit.install','jit.firstExec',
    'jit.emit','jit.install','jit.firstExec']);
  assert.deepEqual(events.filter(e => e.kind==='jit.firstExec').map(e => [e.cpu,e.slot,e.gen]),[[3,1,1],[3,2,2]]);
  assert.throws(() => jitTraceBundle(''),/Review/);
});

test('two emitted regions and a shared V8 promise produce only one compile completion',async () => {
  const ring = createFrameTrace(16);
  let init, connect, resolveCompile;
  const promise = new Promise(resolve => { resolveCompile = resolve; });
  const sandbox = {self:{addEventListener:(_,fn) => { init = fn; }},performance,promise};
  runInNewContext(`
    function startCompileJob(){}
    function isRegion(bytes){return bytes[0]===75}
    function toWasm(){return new Uint8Array(99)}
    function rememberCompiled(){}
    function startSuperBatch(jobs){
      for (const j of jobs) {
        toWasm(j.bytes);
        rememberCompiled(j.key,{promise});
      }
    }
  `+compilerTraceListener(),sandbox);
  init({data:{t:'init',port:{postMessage(){},addEventListener:(_,fn) => { connect=fn; }}}});
  connect({data:{t:'frame-trace',frameTrace:ring}});
  sandbox.startSuperBatch([1,2].map(key => ({cpuId:0,slot:key,key,gen:5,bytes:Uint8Array.of(75)})));
  const count = kind => frameSnapshot(ring).events.filter(e => e.kind===kind).length;
  assert.equal(count('jit.emit'),2);
  assert.equal(count('jit.compile_start'),2);
  assert.equal(count('jit.compile'),0);
  resolveCompile();
  await promise;
  assert.equal(count('jit.compile'),1);
});

test('attribute every qualifying gap, including edges, crossing waits and half-open point events',() => {
  const events = ['input.write','guest.submit','gpu.submit','scanout.present','scanout.stage','scanout.hardware',
    'scanout.unstaged','jit.request','jit.emit','jit.compile','jit.firstExec','reenter.doorbell','reenter.park']
    .map((kind,i) => ({kind,atMs:i,durationMs:3}));
  events.push({kind:'jit.install',atMs:25,installed:5,durationMs:6},{kind:'jit.install',atMs:27,installed:0},
    {kind:'input.write',atMs:33},{kind:'gpu.submit',atMs:115},{kind:'pointer.reversal',atMs:37},
    {kind:'swap.wait',atMs:80,durationMs:60},{kind:'swap.wait',atMs:125,durationMs:20});
  const swaps = [81,33,66,33,150,-5];
  const gaps = summarizeGaps(swaps,events.reverse(),{windowStartMs:0,windowEndMs:115});
  assert.deepEqual(gaps.map(g => [g.startMs,g.durationMs,g.swapWaits,g.swapWaitMs,g.longSwapWaits]),
    [[0,33,1,13,1],[33,33,1,33,1],[81,34,1,10,0]]);
  const [g,h,k] = gaps;
  assert.deepEqual([g.inputWrites,g.guestSubmits,g.gpuSubmits,g.stagedImages,g.presents,g.hardwarePresents,
    g.unstagedPresents,g.jitRequests,g.jitEmits,g.jitCompiles,g.jitInstalls,g.jitFirstExecs,g.reenterDoorbells,
    g.reenterParks,g.jitEmitMs,g.jitCompileMs,g.jitInstallMs],[1,1,1,1,1,1,1,1,1,1,5,1,1,1,3,3,6]);
  assert.deepEqual([h.inputWrites,h.msFromReversal,h.nearestReversalMs,k.gpuSubmits],[1,-4,4,0]);
  assert.equal(summarizeGaps([],[],{windowStartMs:0,windowEndMs:33})[0].durationMs,33);
  assert.deepEqual(summarizeGaps([0,32.999],[]),[]);
  assert.deepEqual(summarizeGaps([0,80],[],{minGapMs:90}),[]);
  assert.throws(() => summarizeGaps([],[],{minGapMs:0}));
});

test('JIT snapshots keep exact compile and install boundaries even between worker polls',() => {
  const timeline = jitSnapshots([
    {kind:'jit.install',atMs:51,installed:0,durationMs:3},
    {kind:'jit.install',atMs:50,installed:2,durationMs:2},
    {kind:'jit.emit',atMs:1},{kind:'jit.compile_start',atMs:4},
    {kind:'jit.compile',atMs:10,durationMs:6},{kind:'jit.firstExec',atMs:75},
  ],[52,50,80,10]);
  assert.equal(timeline.get(10).jitCompiles,0);
  assert.equal(timeline.get(50).jitCompiles,1);
  assert.equal(timeline.get(50).jitInstalls,0);
  assert.equal(timeline.get(52).jitInstalls,2);
  assert.equal(timeline.get(52).jitInstallMs,5);
  assert.equal(timeline.get(52).jitFirstExecs,0);
  assert.equal(timeline.get(80).jitFirstExecs,1);
});

test('guest timing clips individual per-CPU intervals and excludes instruction bias and unrelated batches',() => {
  const row = {pid:13,comm:'SpringBoard',cpu:2,library:'UIKit',offset:'0x123',pc:'0x1000000000000001',tier:'compiled'};
  const batches = [{started:1000,at:1120,rows:[{...row,tier:'decoded'},row,{...row,pc:'0x20',tier:'decoded'},
    {...row,cpu:1,comm:'idle',tier:'idle'},{...row,tier:'instruction'}]},
    {started:1100,at:1110,rows:[row]}];
  const guest = guestSummary(batches,1030,1100);
  assert.equal(guest.modes['WASM dynamic'],1);
  assert.equal(guest.modes.user_mode_loop,0.75);
  assert.equal(guest.modes.idle,70/120);
  assert.equal(guest.instructionSamples,70/120);
  assert.deepEqual(guest.topPCs[0],{pid:13,comm:'SpringBoard',cpu:2,library:'UIKit',offset:'0x123',
    pc:row.pc,blockPc:undefined,component:undefined,count:1.25,modes:{user_mode_loop:0.25,'WASM dynamic':1}});
  const [gap] = stallGaps({startMs:30,endMs:110,rawSwapsMs:[100]},{
    timeOrigin:1000,profile:batches,workers:[{worker:'cpu-2',nodes:[
      {id:1,callFrame:{url:'wasm://jit',functionName:'wasm-function[3]'}},
      {id:2,callFrame:{functionName:'(idle)'}}],samples:[{id:1,atMs:30},{id:2,atMs:100}]}]});
  assert.deepEqual(gap.guest,guest);
  assert.deepEqual(gap.workers,[{worker:'cpu-2',samples:1,leaves:{'WASM dynamic':1}}]);
});

test('serialized SDK drain maps full-width guest PCs and cache offsets to private library tuples',() => {
  const path = '/private/cache/dyld_shared_cache_arm64e.01';
  const index = {'.01':[[512,8192,'UI','UIKitCore']]};
  assert.deepEqual(symbolAt(index,path,8192n),{library:'dyld_shared_cache_arm64e.01',offset:'0x2000'});
  assert.deepEqual(symbolAt(index,'/usr/lib/libobjc.A.dylib',35n),{library:'libobjc.A.dylib',offset:'0x23'});
  const source = `
    const KIND_KERNEL=2,KIND_IDLE=3,S_CPU=32,S_PC=0,TIERS=['none','compiled'],R_TAIL=32;
    const dv = new DataView(new ArrayBuffer(64));
    dv.setUint16(32,9,true);
    dv.setBigUint64(0,0xffff123456788765n,true);
    const probe = {
      drain() {
        const k = true;
        if (!k || this.tEnd) return;
        for (let i=0;i<1;i++) {
          const s=0,pid=42,kind=1,comm="SpringBoard",user=true,tier=1,at=0x10000n;
          const path="${path}",off=530n,proc=undefined;
          const pc = dv.getBigUint64(s + S_PC, true);
          const where = proc === undefined ? path : "";
          const r=16,tail=0;
          if (false) throw Error();
          else dv.setUint32(r + R_TAIL, tail, true);
    }
      }
    };
  `;
  let ms = 0;
  const logs = [];
  runInNewContext(profileBundle(source,index)+'\nprobe.drain(); probe.drain();',{
    performance:{timeOrigin:1000,now:() => ++ms},console:{log:s => logs.push(s)}});
  assert.deepEqual(JSON.parse(logs[0].slice(7)),{started:1001,at:1003,rows:[{cpu:9,pid:42,comm:'SpringBoard',
    tier:'compiled',pc:'0xffff123456788765',blockPc:'0x10000',component:'UI',library:'UIKitCore',offset:'0x12'}]});
  assert.ok(!logs[0].includes('/private/'));
  assert.throws(() => profileBundle(''),/Review/);
});

test('200 ms stall share and counterfactual rate include partial edge stalls and a totally frozen screen',() => {
  const metrics = rawSwapsMs => stallMetrics({rawSwapsMs,startMs:0,endMs:1000});
  assert.deepEqual(metrics([200,250,300,700,800]),{totalStallMs200:800,stallShare:.8,fpsWithoutStalls:25});
  assert.deepEqual(metrics([]),{totalStallMs200:1000,stallShare:1,fpsWithoutStalls:null});
  assert.equal(metrics([100,200,300,400,500,600,700,800,900]).fpsWithoutStalls,9);
  const frozen = visualSummary(0,100,[0,20,40,60,80,100],[[0,42],[34,42],[65,42]]);
  assert.equal(frozen.presentedFps,50);
  assert.equal(frozen.visualFps,0);
  assert.equal(frozen.visualVerified,false);
  assert.equal(visualSummary(0,100,[],[]).hashChanges,null);
  assert.equal(visualSummary(0,100,[50],[[-10,1],[50,2],[100,3]]).hashChanges,0);
});

function row(n) {
  const words = Array(1269).fill(0);
  words[375] = 2701;
  words[384] = 2901;
  words[159] = 3001;
  words[369] = 528*n;
  for (let i=0;i<32;i++) words[i<16 ? 131+i : 349+i-16] = (i+1)*2**31+(i+1)*n;
  for (let i=0;i<10;i++) words[387+i] = (i+1)*n;
  for (let i=0;i<12;i++) words[147+i] = (i+11)*n;
  return {icount:n*1000,words};
}

test('v30 decoder reads all 22 slots, takes MAX of global invalidations and ranks the two opcode banks',() => {
  const snap = n => v30Stats({kwemuCpus:[row(n),null,row(n*2)]});
  const delta = v30Delta([snap(2),snap(3)]);
  const names = ['xferWay0','xferWay1','xferBack','xferMiss','objcSendHit','objcWrapBail','objcSendBail',
    'objcRcHit','objcRcBail','fpInfFast','tlbReadHb','tlbWriteHb','tlbReadRefills','tlbSpanNarrowed',
    'recompStraddle','recompGrow','recompStale','recompEvict','progSaved','progRestored','progInvalidated','progThrottled'];
  names.forEach((name,i) => assert.equal(delta[name],(i+1)*(i===20 ? 2 : 3),name));
  assert.equal(delta.xferHitPct,60);
  assert.equal(delta.jitFp,1584);
  assert.equal(delta.opHist.length,10);
  assert.deepEqual(delta.opHist[0],{signature:'0x00008000',count:96});
  assert.equal(v30Delta([snap(3),snap(2)]),null);
  assert.equal(v30Delta([snap(2),snap(2)]).xferHitPct,null);
  const legacy = row(10);
  legacy.words[159] = 0;
  assert.equal(v30Stats({kwemuCpus:[legacy]}),null);
  assert.throws(() => v30Stats({kwemuCpus:[legacy,row(12)]}),/layout/);
  const cpu = runInNewContext(statsBundle('function cpuCounters(){return {};}')+'\ncpuCounters');
  const data = cpu({kwemuCpus:[row(4)]});
  assert.equal(data.v26stats.jitFp,2112);
  assert.equal(data.v27stats.jitFpSlots[0].length,32);
  assert.equal(data.v30stats.fpInfFast,40);
  assert.equal(cpu({kwemuCpus:[legacy]}).v30stats,null);
});

test('phase deltas separate boots from gestures and retain optional nested v30 fields',() => {
  const a = phaseSnapshot({v27:{jit:{asyncQueued:91,compileUs:800,opfsHits:100,opfsDeliveries:45}},
    coloring:{reused:1},tfUiWait:5});
  const b = phaseSnapshot({jit:{asyncQueued:96,compileUs:880,opfsHits:103,opfsDeliveries:49,newCounter:50},
    v30:{coloring:{reused:6},tfUiWait:20},reenterPath:'doorbell'});
  const d = phaseDelta(a,b);
  assert.deepEqual(d.jit,{asyncQueued:5,compileUs:80,opfsHits:3,opfsDeliveries:4});
  assert.deepEqual(d.v30,{coloring:{reused:5},tfUiWait:15,reenterPath:'doorbell'});
  assert.deepEqual(d.opfs,{deliveries:4});
  assert.equal(phaseDelta(null,b),null);
});

test('memory-only worker records presents and distinguishes both Instant Boot re-entry paths',() => {
  const ring = createFrameTrace();
  const source = `
    const system=true, activeCpus=4, moduleStats=n=>({attempts:n});
    function start(frameTrace, onReport) {
      const traceFrame = system && frameTrace ? frameWriter(frameTrace) : null;
      let reentry;
      onReport(() => {}, (result, ms, reason) => {
          reentry = null;
      });
    }
    function show(frame4,transfer2) { postMessage(frame4, transfer2); }
  `;
  let periodic, report;
  const logs = [];
  runInNewContext(phaseBundle(source)+'\nstart(ring,onReport);show({});',{
    ring,frameWriter,performance:{timeOrigin:200,now:() => 5},postMessage(){},
    setInterval(fn){ periodic=fn; },onReport(_,fn){ report=fn; },console:{log:s => logs.push(JSON.parse(s.slice(9)))}});
  report('doorbell',12);
  periodic();
  report('resumed',80);
  periodic();
  assert.deepEqual(logs,[
    {at:205,jit:{attempts:4},presented:[205],reenterPath:'doorbell'},
    {at:205,jit:{attempts:4},presented:[],reenterPath:'park'}]);
  assert.deepEqual(frameSnapshot(ring).events.map(e => e.kind),['reenter.doorbell','reenter.park']);
});

test('release SDK worker reads v30 diagnostics via its existing table and private buffer header',() => {
  const source = `
    const system=true;
    class Host {
      #buf=48; #table=table; #debugStats; #cpuOfBuf; #big=false; #opts={memory:()=>({buffer})};
      kwemuStats(of = this.#buf) {
        this.#debugStats(this.#cpuOfBuf(BigInt(of)), BigInt(this.#buf));
      }
    }
    if (false) setInterval(() => {
      if (!vm) return;
      const cpu2 = cpuCounters(vm.stats(), false);
    },200);
  `;
  const buffer = new ArrayBuffer(512), view = new DataView(buffer);
  view.setBigUint64(24,0x4b57533000000bb9n,true);
  view.setBigUint64(32,12345n,true);
  view.setBigUint64(40,11n,true);
  view.setBigUint64(240,98765n,true);
  const calls = [];
  const table = {get(i){ assert.equal(i,11); return (...args)=>calls.push(args); }};
  const exec = () => runInNewContext(statsBundle(source)+`
    const host=new Host();
    host.kwemuStats();host.kwemuStats(undefined);host.kwemuStats(256);
    cpuCounters(data)`,{table,buffer,setInterval(){},data:{kwemuCpus:[row(4)]}});
  const cpu = exec();
  assert.equal(cpu.v30stats.tlbReadHb,44);
  assert.deepEqual(calls,[[12345n,48n],[98765n,48n]]);
  view.setBigUint64(24,0n,true);
  assert.throws(exec,/Missing v30stats header/);
});

test('recorder covers all nine windows, both boot markers and the matrix without smearing cold counters',async t => {
  const dir = scratch(t);
  const names = ['unlockAnim','stopwatchDigital','stopwatchAnalog30Hz','controlCenterDrag5s','settingsScrollCold5s',
    'settingsScrollWarm5s','homeIntraPan5s','homePage1Drag8s','homeTodayDrag8s'];
  const windows = {}, page = new EventEmitter(), frames = [], hashes = [], events = [];
  const timeOrigin = 120000;
  page.evaluate = async (_,previous) => previous===undefined
    ? {timeOrigin,firstGlassMs:100,frames,hashes,pointerSamples:[]}
    : JSON.stringify({timeOrigin,capacity:256,total:events.length,events:events.slice(previous)});
  const diag = diagnostics(page,benchOptions(['--stall-profile']),dir);
  const log = (kind,value) => page.emit('console',{text:() => kind+' '+JSON.stringify(value),type:() => 'log'});
  const phase = (at,attempts,presented=[]) => log('LABPHASE',{at:timeOrigin+at,
    jit:{attempts,opfsDeliveries:2*attempts,tfUiWait:attempts*5},presented:presented.map(p => p+timeOrigin)});
  phase(100,300);
  phase(900,600);
  diag.collect(true);
  for (const [i,name] of [...names,'extra'].entries()) {
    const startMs = 1000+i*500, endMs = startMs+400;
    windows[name] = {startMs,endMs};
    frames.push(startMs,startMs+33,startMs+50);
    hashes.push([startMs,0],[startMs+33,2],[startMs+50,2]);
    events.push({seq:i+1,kind:'jit.compile',atMs:startMs+5,durationMs:3});
    phase(startMs,650+10*i);
    phase(endMs,653+10*i,[startMs,startMs+50]);
    log('LABGAP',{started:timeOrigin+startMs-10,at:timeOrigin+startMs+10,
      rows:[{cpu:2,comm:'SpringBoard',pid:57,tier:'compiled',pc:'0x1234'}]});
  }
  const result = {homeMs:900,gestureMatrix:[windows.extra]};
  delete windows.extra;
  await diag.drain();
  await diag.finish(result,windows,false,true);
  assert.equal(result.phases.firstGlass.jit.attempts,300);
  assert.equal(result.phases.home.jit.attempts,600);
  assert.equal(result.traceDropped,0);
  assert.deepEqual(result.visualFailures,[]);
  for (const [i,name] of [...names,'matrix0'].entries()) {
    const win = result[name] ?? result.gestureMatrix[0];
    assert.equal(result.phases[name].jit.attempts,653+10*i);
    assert.equal(win.phaseDelta.jit.attempts,3);
    assert.equal(win.phaseDelta.jit.trace.jitCompiles,1);
    assert.equal(win.phaseDelta.v30.tfUiWait,15);
    assert.equal(win.phaseDelta.opfs.deliveries,6);
    assert.equal(win.rawSwapsMs.length,3);
    assert.equal(win.presentedFrames,2);
    assert.equal(win.hashChanges,1);
    assert.equal(win.verifiedFps,2.5);
    assert.equal(win.stallShare,.875);
    assert.deepEqual(win.stallProfile.map(g => g.durationMs),[33,350]);
    assert.equal(win.stallProfile[0].jitCompiles,1);
    assert.equal(win.stallProfile[0].guest.samples,.5);
  }
  assert.equal(result.stopwatchAnalog30Hz,result.stopwatchAnalog60Hz);
});

const vendor = resolve(process.env.KWEMU_SOURCE || join(here,'vendor'));
test('full v29 without v30-opt accepts the new stats patch with and without pre-applied v27stats',
  {skip:!existsSync(join(vendor,'src/emu/kwemu.zig')) && 'set KWEMU_SOURCE to the pinned checkout'},t => {
    const dir = scratch(t);
    for (const name of ['src','kernel','test','include','build.zig','build.zig.zon'])
      symlinkSync(join(vendor,name),join(dir,name));
    for (const name of readdirSync(here).filter(n => n.startsWith('kw-') || n==='jit-emitter.zig'))
      symlinkSync(join(here,name),join(dir,name));
    const env = {...process.env,KW_V26_SUPEROPS:'0',KW_V27_LEAF_INLINE:'1',KW_V27_OBJC_FUSE:'1',
      KW_V27_PRECISE_INDIRECT:'1',KW_V27_SLIDE:'1',KW_V27_DENSITY_GATE:'0',KW_V27_SAFE_GROW:'1'};
    const tree = join(dir,'patched'), second = join(dir,'second');
    const patch = (name,dest=tree) => execFileSync('python3',['-B','kw-'+name+'.py',dest],{cwd:dir,env,stdio:'pipe'});
    for (const name of ['v26-opt','v27-leaf','v27-policy','v27-codegen',
      'v29-mem','v29-dispatch','v29-objc-fp']) patch(name);
    const read = (file,root=tree) => readFileSync(join(root,file),'utf8');
    const header = read('include/kw_emu.h');
    execFileSync('cp',['-R',tree,second]);
    patch('v26-emitter',second);
    patch('v27-stats',second);
    patch('v30-stats',second);
    patch('v30-stats');
    assert.equal(read('include/kw_emu.h'),header);
    assert.match(header,/#define KW_CPU_SIZE \(24 \* 1024 \* 1024\)/);
    assert.match(read('src/a64/tier.zig'),/jc\.V30\.version\.word\(cpu\)\.\* = 3001/);
    assert.match(read('src/a64/run.zig'),/0x4b575330_00000bb9/);
    for (const path of ['src/emu/jitcore.zig','src/a64/run.zig','src/a64/tier.zig','src/a64/jit/vec.zig',
      'src/a64/jit/objc.zig','src/jit-emitter.zig'])
      assert.ok(read(path)===read(path,second),path);
  });
