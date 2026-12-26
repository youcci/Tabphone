// SPDX-License-Identifier: AGPL-3.0-only
// Node fixtures only. KWEMU_SOURCE can point to the pinned, pristine
// unkernel checkout when the ignored ./vendor directory isn't present.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import {benchOptions, experiment, startOrigin, verifyRestart, suiteChecks, jitCache, opfsMetrics, diffMetrics,
  gestureMatrix, pointerTurns, deliveredTurns, summarizeWindow, inputLatency, strokeMovement, wasmTypes,
  v26Stats, statsBundle, statsDelta} from './bench-fps-v27.mjs';
import {summarizeWindow as window26} from './bench-fps-v26.mjs';
import {selectHostProfile, fullVmRequired, checkGuestVm} from './host-scaling.mjs';
import {createFrameTrace, frameWriter, frameSnapshot, tracedPanel, compilerTraceListener, observeJitPorts} from './frame-trace.mjs';
import {inputPacket} from '../app/panel.mjs';

const here = fileURLToPath(new URL('.',import.meta.url));
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(),'tabphone-v27-test-'));
  t.after(() => rmSync(dir,{force:true,recursive:true}));
  return dir;
}

test('flags default to cold, accept environment overrides and refuse ambiguous modes', () => {
  assert.deepEqual(benchOptions(),{intraPeriodMs:1800,frameTrace:false,probeHomeX:false,
    enforceFullVm:false,gestureMatrix:false,warmOpfs:false,instantBoot:false});
  assert.deepEqual(benchOptions(['--warm-opfs','--gesture-matrix','--frame-trace','--probe-home-x','--intra-period-ms=2600'],
    {LAB_ENFORCE_FULL_VM:'1'}),{intraPeriodMs:2600,frameTrace:true,probeHomeX:true,
    enforceFullVm:true,gestureMatrix:true,warmOpfs:true,instantBoot:false});
  assert.ok(benchOptions(['--instant-boot']).instantBoot);
  assert.ok(benchOptions([],{LAB_ADAPTIVE_HOST:'0'}).enforceFullVm);
  assert.throws(() => benchOptions(['--instant-boot'],{LAB_WARM_OPFS:'1'}),/separately/);
  assert.throws(() => benchOptions(['--warm-opfs','--instant-boot']),/separately/);
  for (const arg of ['--warm','--intra-period-ms=0','--intra-period-ms=NaN','--intra-period-ms=','--intra-period-ms=-1'])
    assert.throws(() => benchOptions([arg]));
});

test('pinned VMs have exactly 16 cores and 3840 MiB, logging requested and actual across restores', t => {
  const log = t.mock.method(console,'info',()=>{});
  const env = {LAB_ENFORCE_FULL_VM:'1',navigator:{hardwareConcurrency:2,deviceMemory:2}};
  assert.equal(fullVmRequired(env),true);
  for (const [configuredCpus,configuredMemoryMiB] of [[4,2048],[24,8192],[16,3840]]) {
    const p = selectHostProfile(env,{adaptive:true,configuredCpus,configuredMemoryMiB});
    assert.deepEqual([p.requestedCpus,p.requestedRamMiB,p.cpus,p.memoryMiB,p.adaptive,p.memoryFallbackMiB],
      [configuredCpus,configuredMemoryMiB,16,3840,false,[]]);
    checkGuestVm({...p,ramMiB:p.memoryMiB},true);
  }
  assert.match(log.mock.calls[0].arguments[0],/requested 4 vCPUs \/ 2048 MiB, actual 16 vCPUs \/ 3840 MiB/);
  for (const [cpus,ramMiB] of [[16,3072],[15,3840],[17,3840],[16,4096],[16,NaN],[undefined,3840]]) {
    assert.throws(() => checkGuestVm({cpus,ramMiB,restored:true},true),/Full VM|Missing actual/);
  }
  const adaptive = selectHostProfile({navigator:env.navigator});
  assert.deepEqual([adaptive.cpus,adaptive.memoryMiB,adaptive.memoryFallbackMiB],[4,2560,[2048]]);
});

test('preserves the v26 half-open window, all percentile fields and full silent seconds', () => {
  const swaps = [-8,100,116.9,134.4,152.4,172.4,2100,3100];
  const old = window26(swaps,100,3100);
  const win = summarizeWindow(swaps,100,3100);
  for (const [k,v] of Object.entries(old)) assert.deepEqual(win[k],v,k);
  assert.equal(win.zeroFrameSeconds,1);
  assert.equal(summarizeWindow([],50,2550).zeroFrameSeconds,2);
  assert.equal(summarizeWindow([],50,950).zeroFrameSeconds,0);
  assert.equal(win.gaps.length,win.gapsOver50ms);
  assert.ok(!('latency' in win));
  assert.equal(summarizeWindow([],0,1000,[],[]).latency.inputToPresent.p95Ms,null);
  assert.throws(() => summarizeWindow([],1,1));
});

test('actual pointer turns ignore repeats, hover and releases, including delayed samples', () => {
  const points = [[0,1,0,0],[1,0,10,20],[10,1,10,12],[23,1,10,2],[50,1,10,2],[61,1,10,4],
    [78,1,10,20],[144,1,10,17],[145,2,10,16],[148,0,70,0],[158,1,6,0],[191,1,7,0],[193,3,7,0]];
  assert.deepEqual(pointerTurns(points),[23,78,158]);
  const s = summarizeWindow([80,100,400,480,500,700,780,800,970],0,1000,[201,235,900]);
  assert.equal(s.gapsNearReversal,2);
  assert.deepEqual(s.gaps.find(g => g.startMs === 100).reversalOffsetsMs,[-101,-135]);
  // Include ±100 ms, exclude even slightly later. One gap can span many reversals.
  assert.equal(summarizeWindow([15,80,120,155,190],0,200,[180]).gapsNearReversal,1);
  assert.equal(summarizeWindow([15,80,120,155,190],0,200,[180.01]).gapsNearReversal,0);
  assert.equal(summarizeWindow([],0,2000,[100,900,1700]).gapsNearReversal,1);
});

test('a gesture reversal may arrive at vsock much later or disappear in coalescing', () => {
  const raw = [[1,0,9,3,1],[9,1,7,3,9],[17,1,4,3,17],[25,1,8,3,25],[27,2,8,3,27]];
  const events = raw.flatMap(([sourceMs,phase],i) => [
    {kind:'input.receive',phase,inputSeq:i+1,sourceMs,atMs:sourceMs+2},
    {kind:'input.guest',phase,inputSeq:i+1,atMs:sourceMs+200},
  ]).sort((a,b) => a.atMs-b.atMs);
  const turns = pointerTurns(raw), delivered = deliveredTurns(raw,events);
  assert.deepEqual(turns,[17]);
  assert.deepEqual(delivered,[217]);
  const w = summarizeWindow([21,44,68,93,110,138,169,244,268,292],0,300,turns,events,delivered);
  assert.deepEqual([w.gapsNearReversal,w.gapsNearGuestReversal],[0,1]);
  assert.deepEqual(deliveredTurns(raw,events.filter(e => e.inputSeq!==3)),[209]);
  assert.equal(deliveredTurns(raw,events.map(e => ({...e,sourceMs:0}))),null);
});

test('matrix varies distance and starting position independently at all three reversal periods', () => {
  const matrix = gestureMatrix();
  assert.equal(matrix.length,18);
  for (const axis of ['settings','home']) for (const period of [1200,1800,2600]) {
    const rows = matrix.filter(r => r.axis === axis && r.reversalPeriodMs === period);
    assert.ok(rows.every(r => r.periodMs === period*2 && r.from <= 1 && r.from-r.travel > 0));
    const [base,short,shift] = rows;
    assert.equal(base.from,short.from);
    assert.equal(base.travel,shift.travel);
    assert.notEqual(base.from,shift.from);
    assert.notEqual(base.travel,short.travel);
  }
});

test('Home movement requires coherent horizontal displacement over multiple bands', () => {
  const pixels = (off = 0) => Uint8Array.from({length:96*144*3},(_,i) => {
    const x = Math.floor(i/3)%96+off, y = Math.floor(i/(96*3));
    return ((x*137)^(x*y*17)^(y*3)) & 255;
  });
  const a = pixels();
  const idle = strokeMovement(a,a,a);
  assert.equal(idle.pageMoved,false);
  assert.equal(idle.identicalStrokeFrames,true);
  const clock = a.slice();
  clock.fill(42,0,96*3*4);
  const tick = strokeMovement(a,clock,a);
  assert.equal(tick.pageMoved,false);
  assert.equal(tick.identicalStrokeFrames,false);
  assert.equal(strokeMovement(a,new Uint8Array(a.length),a).pageMoved,false);
  const shifted = strokeMovement(a,pixels(11),clock);
  assert.equal(shifted.pageMoved,true);
  assert.equal(shifted.strokeDiff.shiftPx,11);
  assert.equal(shifted.identicalStrokeFrames,false);
  assert.notEqual(shifted.strokeHashes.mid,shifted.strokeHashes.before);
  assert.equal(strokeMovement(a,pixels(11),pixels(11)).pageMoved,false);
  assert.throws(() => strokeMovement(a,a.slice(1),a));
});

test('Wasm memory and table widths come independently from imported or defined limits', () => {
  const header = [0,97,115,109,1,0,0,0];
  const section = (id,bytes) => [id,bytes.length,...bytes];
  for (const m of [0,4]) for (const t of [0,4]) {
    const limits = [m|3,1,128,1], table = [0x70,t,1];
    const expected = {memoryType:m?'memory64':'memory32',tableType:t?'table64':'table32'};
    const imports = [3,0,0,0,0, 0,0,2,...limits, 0,0,1,...table];
    assert.deepEqual(wasmTypes(Uint8Array.from([...header,...section(2,imports)])),expected);
    assert.deepEqual(wasmTypes(Uint8Array.from([...header,...section(4,[1,...table]),...section(5,[1,...limits])])),expected);
  }
  assert.throws(() => wasmTypes(header),/Missing/);
  assert.throws(() => wasmTypes([...header,2,6,1]),/Truncated/);
});

test('missing OPFS, FS errors, metadata-only and payload sizes remain distinguishable',async () => {
  const dir = {async *values(){
    for (const [name,size] of [['meta-s1.json',2],['cache-s1.bin',70],['ui-cache-s2.bin',90]])
      yield {kind:'file',name,getFile:async () => ({size})};
    yield {kind:'directory'};
  }};
  const info = await jitCache({getDirectory:async () => ({getDirectoryHandle:async name => {
    assert.equal(name,'tabphone-v10-jit-cache');
    return dir;
  }})});
  assert.deepEqual([info.bytes,info.payloadBytes,info.files],[162,160,3]);
  const absent = name => jitCache({getDirectory:async () => { throw Object.assign(Error(),{name}); }});
  assert.equal((await absent('NotFoundError')).bytes,0);
  assert.equal((await absent('SecurityError')).error,'SecurityError');
});

test('OPFS unique demand hits are never inferred from deliveries, JIT hits or broadcasts', () => {
  assert.deepEqual(opfsMetrics({jit:{hits:9,remoteHits:4,prewarmed:6}}),
    {uniqueHits:null,deliveries:null,prewarmed:6,bytesWritten:null});
  const a = {jit:{tfBeforeInstall:3,densitySkipped:7,opfsBytesWritten:10,leafInlined:3},
    gpu:{newMetalCounter:44},opfs:{uniqueHits:1}};
  const b = {jit:{tfBeforeInstall:6,densitySkipped:19,opfsBytesWritten:75,leafInlined:7,opfsUniqueHits:2,
    opfsDeliveries:32,prewarmed:48},gpu:{newMetalCounter:56},opfs:{uniqueHits:2}};
  assert.deepEqual(opfsMetrics(b),{uniqueHits:2,deliveries:32,prewarmed:48,bytesWritten:75});
  const delta = diffMetrics(a,b);
  assert.deepEqual([delta.tfBeforeInstall,delta.densitySkipped,delta.opfsBytesWritten,delta.leafInlined],[3,12,65,4]);
  assert.deepEqual([delta.v27.gpu.newMetalCounter,delta.v27.opfs.uniqueHits],[12,1]);
  const grouped = diffMetrics({jit:{opfs:{bytesWritten:21}},metal:{densitySkipped:7}},
    {jit:{opfs:{bytesWritten:91}},metal:{densitySkipped:11}});
  assert.deepEqual([grouped.opfsBytesWritten,grouped.densitySkipped],[70,4]);
  assert.equal(diffMetrics({},{}).tfBeforeInstall,null);
});

test('two actual launcher processes terminate in order, keep the same profile and reject port fallback',async t => {
  const pkg = scratch(t);
  const marker = join(pkg,'lifecycle');
  // No sockets or real ports: a stand-in start.cjs only reports its URL.
  writeFileSync(join(pkg,'start.cjs'),[
    'const {appendFileSync}=require("node:fs");',
    'const log=s=>appendFileSync('+JSON.stringify(marker)+',s+" "+process.pid+"\\n");',
    'log("start");',
    'process.on("SIGTERM",()=>{log("stop");process.exit(0)});',
    'console.log("http://127.0.0.1:"+process.env.TABPHONE_PORT+"/"+process.pid+"/");',
    'setInterval(()=>{},1000);',
  ].join('\n'));
  const opts = benchOptions(['--warm-opfs']);
  let kept;
  await experiment(opts,pkg,async ({profile,captures,first}) => {
    const launcher = await startOrigin(pkg,opts);
    try {
      assert.equal(new URL(launcher.url).origin,'http://127.0.0.1:41926');
      assert.ok(existsSync(profile));
      if (!first) {
        assert.equal(captures,join(pkg,'cold'));
        kept = profile;
        writeFileSync(join(profile,'persistent'),'yes');
        return {url:launcher.url};
      }
      assert.equal(captures,pkg);
      assert.notEqual(launcher.url,first.url);
      assert.equal(profile,kept);
      assert.equal(readFileSync(join(profile,'persistent'),'utf8'),'yes');
    } finally { await launcher.close(); }
  });
  assert.equal(existsSync(kept),false);
  assert.deepEqual(readFileSync(marker,'utf8').trim().split('\n').map(l => l.split(' ')[0]),['start','stop','start','stop']);
  writeFileSync(join(pkg,'start.cjs'),'console.log("http://127.0.0.1:41927/fallback/");setInterval(()=>{},1000);');
  await assert.rejects(startOrigin(pkg,opts),/41926/);
  let failedProfile;
  await assert.rejects(experiment(opts,pkg,async ({profile}) => {
    failedProfile = profile;
    throw Error('boot refused');
  }),/boot refused/);
  assert.equal(existsSync(failedProfile),false);
});

test('restart validates storage identity, persisted bytes, and observed VM restore mode', () => {
  const cold = {origin:'http://127.0.0.1:41926',profileId:'a',homeSec:10,checkpointPersisted:true,saveMs:504,
    browserVersion:'123',vm:{cpus:16,ramMiB:3840}};
  const warm = {...cold,cache:{payloadBytes:100}};
  const opts = benchOptions(['--warm-opfs']), instant = benchOptions(['--instant-boot']);
  const vm = {...cold.vm,restored:false}, restored = {...vm,restored:true};
  assert.ok(verifyRestart(cold,warm,vm,opts).originStableAcrossRestart);
  const resume = verifyRestart(cold,warm,restored,instant);
  assert.ok(resume.zeroClick);
  assert.equal(resume.checkpointSaveMs,504);
  for (const patch of [{origin:'http://127.0.0.1:41927'},{profileId:'b'},{cache:{payloadBytes:0}},{browserVersion:'124'}])
    assert.throws(() => verifyRestart(cold,{...warm,...patch},vm,opts));
  for (const patch of [{cpus:8},{ramMiB:3072}])
    assert.throws(() => verifyRestart(cold,warm,{...vm,...patch},opts));
  assert.throws(() => verifyRestart({...cold,checkpointPersisted:false},warm,restored,instant));
  assert.throws(() => verifyRestart(cold,warm,vm,instant));
  assert.throws(() => verifyRestart(cold,warm,restored,opts));
});

test('a scored suite must have every interaction window and three verified Home drags', () => {
  const suite = {stopwatchDigital:{},stopwatchAnalog60Hz:{},controlCenterDrag5s:{},
    settingsScrollCold5s:{},settingsScrollWarm5s:{},homeIntraPan5s:{pageMoved:true},
    homePage1Drag8s:{pageMoved:true},homeTodayDrag8s:{pageMoved:true},unlockAnim:null};
  assert.ok(suiteChecks(suite).valid);
  for (const key of Object.keys(suite).filter(k => k.startsWith('home')))
    assert.deepEqual(suiteChecks({...suite,[key]:{pageMoved:false}}),{valid:false,missingWindows:[],invalidStrokes:[key]});
  assert.deepEqual(suiteChecks({...suite,controlCenterDrag5s:null}),
    {valid:false,missingWindows:['controlCenterDrag5s'],invalidStrokes:[]});
});

test('input sequence survives move thinning, panel writes and frame-in-flight ordering',async () => {
  const ring = createFrameTrace(60), write = frameWriter(ring), other = frameWriter(structuredClone(ring));
  const sent = [];
  const socket = await tracedPanel({connect:async () => ({
    readable:123,writable:{getWriter:() => ({write:async data => sent.push(data)})},
  })},write).connect(27042);
  const w = socket.writable.getWriter();
  const post = (phase,x) => {
    const data = {phase,x,y:.5};
    write.capture(data);
    write('input.receive',phase,performance.now());
    return inputPacket(data);
  };
  await w.write(post(0,.5));
  write('guest.submit',1,2,3,200);
  post(1,.4);
  post(1,.3);
  await w.write(post(1,.2));
  write('scanout.hardware',15,10);
  other('frame.receive',15,10,1);
  write('guest.submit',1,2,4,202);
  write('gpu.submit',.1);
  write('scanout.hardware',16,11);
  await w.write(post(2,.2));
  other('input.receive',0,33);
  const {events} = frameSnapshot(ring);
  const seqs = kind => events.filter(e => e.kind === kind).map(e => e.inputSeq);
  assert.deepEqual(seqs('input.receive'),[1,2,3,4,5,6]);
  assert.deepEqual(seqs('input.coalesce'),[2,3]);
  assert.deepEqual(seqs('input.dispatch'),[1,4,5]);
  assert.deepEqual(seqs('input.write'),[1,4,5]);
  assert.deepEqual(seqs('input.guest'),[1,4,5]);
  assert.deepEqual(seqs('guest.submit'),[1,4]);
  assert.deepEqual(seqs('scanout.hardware'),[1,4]);
  assert.deepEqual(seqs('gpu.submit'),[4]);
  assert.deepEqual(seqs('frame.receive'),[1]);
  assert.equal(sent.length,3);
  assert.equal(events.some(e => 'x' in e || 'y' in e || 'point' in e),false);
  assert.throws(() => write('unknown-event'),/Unknown/);
});

test('failed panel writes do not reach the guest watermark', async () => {
  const ring = createFrameTrace(5), write = frameWriter(ring);
  const vm = {connect:async () => ({writable:{getWriter:() => ({write:async () => { throw Error('closed'); }})}})};
  const socket = await tracedPanel(vm,write).connect(0);
  write('input.receive',1,1);
  await assert.rejects(socket.writable.getWriter().write(inputPacket({phase:1,x:.4,y:.3})),/closed/);
  assert.deepEqual(frameSnapshot(ring).events.map(e => e.kind),['input.receive','input.dispatch']);
});

test('latency associates only a subsequent submitted, presented frame and counts each input once', () => {
  const events = [
    ['input.receive',10,1,6], ['input.dispatch',10.25,1], ['input.guest',11,1], ['scanout.hardware',13,1],
    ['guest.submit',14,1], ['guest.submit',16,1], ['scanout.hardware',24,1], ['scanout.hardware',30,1],
    ['input.receive',32,2,0], ['input.coalesce',33,2], ['input.receive',34,3,31], ['input.guest',40,3],
    ['guest.submit',41,3], ['scanout.hardware',60,3],
  ].map(([kind,atMs,inputSeq,sourceMs]) => ({kind,atMs,inputSeq,sourceMs}));
  const lat = inputLatency(events,0,60);
  assert.deepEqual([lat.received,lat.coalesced,lat.delivered,lat.missingSource],[3,1,2,1]);
  assert.deepEqual([lat.inputToReceive.maxMs,lat.receiveToDispatch.maxMs,lat.dispatchToGuest.maxMs],[4,.25,.75]);
  assert.equal(lat.inputToSubmit.samples,2);
  assert.equal(lat.submitToPresent.maxMs,10);
  assert.equal(lat.inputToPresent.samples,1);
  assert.equal(lat.inputToPresent.p50Ms,18);
  assert.equal(summarizeWindow([14,57],0,61,[],events).latency.inputToPresent.maxMs,29);
});

test('compiler observes real submissions, tier confirmation and installation, without logging keys or payloads',async () => {
  const ring = createFrameTrace(32);
  const state = {self:{addEventListener:(_,fn) => {state.listener=fn;}},performance};
  runInNewContext([
    'function rememberCompiled(key, entry) {}',
    'function startCompileJob(job) {if(!job.cached) rememberCompiled(job.key,{});}',
    'function startSuperBatch(jobs) { for(const job of jobs) rememberCompiled(job.key,{}); }',
    'function prewarmModuleOffThread(module) {return {exports:module};}',
    'function count() {}',
    'async function tierUp(fn) { if (fn.promoted) count("turbofanPretiered"); }',
    compilerTraceListener(),
  ].join('\n'),state);
  let onTrace;
  const replies = [], port = {addEventListener:(_,fn) => {onTrace=fn;},postMessage:d => replies.push(d)};
  state.listener({data:{t:'init',cpu:3,port}});
  onTrace({data:{t:'frame-trace',frameTrace:ring}});
  const job = {cpuId:3,key:'private',slot:8,gen:4,bytes:[1,2,3]};
  state.startCompileJob({...job,cached:true});
  state.startCompileJob(job);
  const module = {f:()=>{}};
  state.prewarmModuleOffThread(module);
  port.postMessage({...job,t:'compiled',module});
  await state.tierUp(module.f);
  module.f.promoted = true;
  await state.tierUp(module.f);
  const counters = new Uint32Array(new SharedArrayBuffer(4*20*4));
  const p = {onmessage:() => {counters[3*20+14]++;},postMessage:()=>{}};
  observeJitPorts([p],3,counters,frameWriter(ring));
  p.onmessage({data:replies[0]});
  state.startSuperBatch([job,{...job,key:'second',slot:9}]);
  const {events} = frameSnapshot(ring);
  assert.deepEqual(events.map(e => e.kind),['jit.compile_start','jit.ready','jit.tf_ready','jit.receive','jit.install',
    'jit.compile_start','jit.compile_start']);
  assert.ok(events.slice(0,5).every(e => e.cpu===3 && e.slot===8 && e.gen===4));
  assert.equal(events[4].installed,1);
  assert.equal(events[6].batchSize,2);
  assert.doesNotMatch(JSON.stringify(events),/private|bytes|module/);
});

test('v26stats aggregates only tagged counters and computes the rate on the retired delta', () => {
  function row(icount, n) {
    const words = Array(1269).fill(0);
    words[205+170] = 2701;
    words[111] = n;
    words[130] = 2*n;
    words[397] = 4*n;
    words[398] = 3*n;
    words[399] = 8*n;
    words[204] = 6*n;
    for (let k=163; k<=169; k++) words[205+k] = (k-162)*n;
    words[161] = 7*n;
    words[167] = 2*n;
    words[168] = 3*n;
    words[169] = 4*n;
    words[170] = 11*n;
    words[1268] = 0x12345678; // private word must not survive aggregation
    return {icount,words};
  }
  const a = v26Stats({kwemuCpus:[row(400000,1),undefined,row(600000,2)]});
  const data = {kwemuCpus:[row(1400000,4),undefined,row(1600000,3)]};
  const b = v26Stats(data);
  const delta = statsDelta(a,b);
  assert.deepEqual([delta.cpus,delta.retired,delta.redecodes,delta.redecodesPerMillionInsns],[2,2000000,20,10]);
  assert.deepEqual([delta.conflictEvictions,delta.remapped,delta.nurseryResets],[44,16,28]);
  assert.deepEqual([delta.remainingHeatLog2[0],delta.remainingHeatLog2[19],delta.countdownInsns],[4,8,12]);
  assert.deepEqual([delta.neverCompilableInsns,delta.handbackInsns,delta.handbacks],[16,32,24]);
  assert.deepEqual([delta.stubs,delta.jitFp,delta.tlbHandbacks,delta.bl,delta.smallLeafCalls,
    delta.indirectBranches,delta.returns],[4,8,12,16,20,24,28]);
  assert.doesNotMatch(JSON.stringify(b),/305419896/);
  assert.equal(statsDelta(b,a),null);
  assert.equal(statsDelta(a,{...b,cpus:1}),null);
  assert.equal(statsDelta(a,a).redecodesPerMillionInsns,null);
  const fixture = {data};
  runInNewContext(statsBundle('function cpuCounters(stats,pairs) {return {pairs};}')+'\nresult=cpuCounters(data,true);',fixture);
  assert.equal(fixture.result.pairs,true);
  assert.deepEqual(JSON.parse(JSON.stringify(fixture.result.v26stats)),b);
  assert.throws(() => statsBundle('nothing'),/Missing/);
  data.kwemuCpus[0].words[375] = 0;
  assert.throws(() => v26Stats(data),/layout/);
  assert.equal(v26Stats({kwemuCpus:[]}),null);
});

const script = join(here,'kw-v27-stats.py');
const python = (args,cwd=here) => execFileSync('python3',['-B',...args],{cwd,encoding:'utf8',stdio:'pipe'});
test('Python patch parses, rejects a pristine tree, and is absent from the release chain', t => {
  const clean = scratch(t);
  python(['-c','import ast,sys; ast.parse(open(sys.argv[1]).read())',script]);
  assert.throws(() => python([script,clean]),/kw-v26-opt\.py/);
  assert.deepEqual(readdirSync(clean),[]);
  const rebuild = readFileSync(join(here,'kw-rebuild.sh'),'utf8');
  for (const rel of ['v26','v27']) {
    const m = rebuild.match(new RegExp(`if \\[\\[ " \\$KW_VARIANTS " == \\*' ${rel} '\\* \\]\\]; then([\\s\\S]*?)\\nfi`));
    assert.ok(m,'Missing release block for '+rel);
    assert.doesNotMatch(m[1],/kw-v27-stats\.py/);
  }
});

const source = resolve(process.env.KWEMU_SOURCE || join(here,'vendor'));
test('real pinned v26 optimizer + baseline + emitter accept one diagnostic patch, without modifying release files',
  {skip:!existsSync(join(source,'src/emu/kwemu.zig')) && 'set KWEMU_SOURCE to the clean pinned vendor tree'},t => {
    const dir = scratch(t), tree = join(dir,'v26stats');
    for (const name of ['src','kernel','test','include','build.zig','build.zig.zon'])
      symlinkSync(join(source,name),join(dir,name));
    for (const name of readdirSync(here).filter(n => n.startsWith('kw-') || n === 'jit-emitter.zig'))
      symlinkSync(join(here,name),join(dir,name));
    for (const name of ['kw-v26-opt.py','kw-v26-baseline.py','kw-v26-emitter.py']) python([name,tree],dir);
    const read = name => readFileSync(join(tree,name),'utf8');
    const before = ['build.zig','include/kw_emu.h','src/a64/run.zig'].map(read);
    const oldStamp = /const src_stamp: u32 = (\w+);/.exec(read('src/jit-emitter.zig'))[1];
    assert.match(python([script,tree],dir),/Applied kw-v27-stats/);
    assert.deepEqual(['build.zig','include/kw_emu.h','src/a64/run.zig'].map(read),before);
    assert.ok(read('src/jit-emitter.zig').includes('else '+oldStamp+';'));
    assert.match(read('src/a64/tier.zig'),/remainingHeat\(&cpu\.priv\.stats/);
    assert.match(read('src/emu/jitcore.zig'),/if \(kwemu.stats_on\) e.statCx\(Cx.tlb_handbacks\)/);
    const patched = read('src/a64/tier.zig');
    assert.throws(() => python([script,tree],dir),/v26 anchor/);
    assert.equal(read('src/a64/tier.zig'),patched);
  });
