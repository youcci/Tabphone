// SPDX-License-Identifier: AGPL-3.0-only
// Private local diagnostics. Guest PCs, process names and library offsets
// are captured only for --stall-profile. Never ship this runner in the kit.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {stockScreen, dragScreen} from '../app/metal-home-check.mjs';
import {component} from './activity.mjs';
import {gridState} from './grid-check.mjs';
import {compress, workerSampler} from './host-profile.mjs';
import {checkGuestVm} from './host-scaling.mjs';
import {experiment, startOrigin, verifyRestart, jitCache, opfsMetrics,
  gestureMatrix, homeScreen, strokeMovement, pointerTurns, deliveredTurns, summarizeWindow,
  wasmTypes, counterDelta, diffMetrics, suiteChecks, statsBundle as bundle26,
  statsDelta as delta26} from './bench-fps-v27.mjs';
import {benchOptions as options29, gesturePhase, cdpSamples, statsBundle as bundle29,
  v27Stats, v27Delta, stopwatchFace, swipeAnalog, iosCadenceNote} from './bench-fps-v29.mjs';
import {summarizeGaps, jitSnapshots, firstExecution, frameWriter} from './frame-trace.mjs';

export function benchOptions(args = [], env = {}) {
  const values = args.filter(a => a.startsWith('--gap-ms='));
  const gapMs = Number(values[0]?.slice(9) ?? env.LAB_GAP_MS ?? 33);
  if (values.length > 1 || !Number.isFinite(gapMs) || gapMs <= 0)
    throw Error('Expected one positive --gap-ms=<ms>');
  return {...options29(args.filter(a => !values.includes(a)), env), gapMs};
}

// Keep the per-CPU packed histogram until after subtraction. v29stats can
// also be an older kernel with just the v27 counters. Never decode its
// reserved words as measured zeroes.
export function v30Stats(stats) {
  const base = v27Stats(stats);
  if (!base) return null;
  const rows = stats.kwemuCpus.filter(Boolean);
  const marker = 11 + 148;
  if (rows.every(r => !r.words[marker])) return null;
  if (!rows.every(r => r.words[marker] === 3001)) throw Error('Mixed or unknown v30stats layout');
  const names = ['xferWay0','xferWay1','xferBack','xferMiss','objcSendHit','objcWrapBail','objcSendBail',
    'objcRcHit','objcRcBail','fpInfFast','tlbReadHb','tlbWriteHb','tlbReadRefills','tlbSpanNarrowed',
    'recompStraddle','recompGrow','recompStale','recompEvict','progSaved','progRestored','progInvalidated','progThrottled'];
  const counters = {};
  names.forEach((name,i) => {
    const index = i<10 ? 205+182+i : 11+136+i-10;
    const values = rows.map(r => r.words[index]);
    if (values.some(n => !Number.isSafeInteger(n) || n<0)) throw Error('Invalid v30stats '+name);
    counters[name] = name==='progInvalidated' ? Math.max(...values) : values.reduce((a,b) => a+b,0);
  });
  return {...base, counters};
}

export function v30Delta(samples) {
  const fp = v27Delta(samples);
  if (!fp || samples.some(s => !s.counters)) return null;
  const out = {};
  for (const key of Object.keys(samples[0].counters)) {
    if (samples.some((s,i) => i && s.counters[key] < samples[i-1].counters[key])) return null;
    out[key] = samples.at(-1).counters[key] - samples[0].counters[key];
  }
  const hits = out.xferWay0 + out.xferWay1 + out.xferBack;
  const attempts = hits + out.xferMiss;
  return {...out, xferHitPct:attempts ? round(100*hits/attempts) : null,
    jitFp:fp.jitFp, opHist:fp.jitFpOpcodes.slice(0,10)};
}

function replaceOnce(source, pattern, replacement) {
  if (source.split(pattern).length !== 2) throw Error('Review diagnostic hook '+pattern);
  return source.replace(pattern, () => replacement);
}

// The unmodified server validates v29 kernels against their digest and
// release ABI. Restore its LABCPU timer only in our in-memory worker.
// The table reader uses the SDK's own free emit buffer and kwemuStats
// copy loop. Older v29stats already exports the two debug functions.
export function statsBundle(source) {
  if (!/\bfunction cpuCounters\(/.test(source)) {
    const timer = /if \(false\) setInterval\(\(\) => \{(?=[^{}]+cpuCounters\(vm\.stats\(\))/;
    source = replaceOnce(source, timer, 'if (system) setInterval(() => {');
    const counters = readFileSync(new URL('./kw-counters.mjs',import.meta.url),'utf8').replace(/^export /gm,'');
    source += '\nvar cpuCounters = (() => {\n'+counters+'\nreturn cpuCounters; })();\n';
    const method = 'kwemuStats(of = this.#buf) {';
    source = replaceOnce(source,method,method+`
    // Only the zero-argument call means CPU 0. An unready secondary
    // passes undefined explicitly and must not count CPU 0 twice.
    if (arguments.length && arguments[0] === undefined) return;
    if (!this.#debugStats && this.#buf !== undefined && this.#table) {
      const header = new DataView(this.#opts.memory().buffer);
      if (header.getBigUint64(this.#buf-24,true) !== 0x4b57533000000bb9n) throw Error("Missing v30stats header");
      const index = header.getBigUint64(this.#buf-8,true);
      this.#debugStats = this.#table.get(this.#big ? index : Number(index));
      this.#cpuOfBuf = buf => new DataView(this.#opts.memory().buffer).getBigUint64(Number(buf)-16,true);
    }`);
  }
  return bundle29(source) + `
{
  const previous = cpuCounters, v27Stats = ${v27Stats}, read = ${v30Stats};
  cpuCounters = (stats,pairs) => {
    const cpu = previous(stats,pairs);
    if (cpu) cpu.v30stats = read(stats)?.counters ?? null;
    return cpu;
  };
}\n`;
}

// The v29 stage map intentionally folds several libraries into each UI
// group. For a private profile retain the basename of each mapped image
// as well. Run the existing read-only indexer before starting the timer.
// Reuse this index across a restart, without writing it into the site.
let symbols;
function symbolIndex() {
  if (symbols) return symbols;
  const file = 'tmp/ios-stages.json';
  const fallback = existsSync(file) ? JSON.parse(readFileSync(file,'utf8')) : {};
  if (Object.values(fallback).some(ranges => ranges[0]?.[3])) return symbols = fallback;
  let script = readFileSync(new URL('./stage-map.py',import.meta.url),'utf8');
  script = replaceOnce(script,'if category:images[base]=category','if category:images[base]=(category,name)');
  script = replaceOnce(script,'[foff,foff+vsize,label]','[foff,foff+vsize,*label]');
  try {
    const json = execFileSync('python3',['-B','-c',script,'../inputs/data.img','--ui'],
      {encoding:'utf8',stdio:['ignore','pipe','pipe']});
    return symbols = JSON.parse(json);
  } catch {
    console.warn('[kw_prof] No named dyld index. Reporting available stage groups and cache file offsets.');
    return symbols = fallback;
  }
}

// Only names and file-relative locations in the private profile, never
// directory paths. SDK offsets are for the block when a block is present.
export function symbolAt(index, path, off) {
  const file = path.split('/').at(-1);
  const suffix = /^dyld_shared_cache_arm64e(\.\d+)?$/.exec(file);
  const range = suffix && index[suffix[1] ?? '']?.find(([lo,hi]) => off>=lo && off<hi);
  const base = range?.[3] ? BigInt(range[0]) : 0n;
  return {library:range?.[3] ?? file, offset:'0x'+(BigInt(off)-base).toString(16)};
}

export function profileBundle(source,index = {}) {
  function after(marker,code) {
    source = replaceOnce(source,marker,marker+code);
  }
  after('if (!k || this.tEnd) return;', `
    const started = this.gapDrainStart;
    this.gapDrainStart = performance.timeOrigin + performance.now();
    this.gapRows = [];`);
  after('else dv.setUint32(r + R_TAIL, tail, true);\n    }', `
    if (started != null && this.gapRows.length)
      console.log("LABGAP "+JSON.stringify({started,at:performance.timeOrigin+performance.now(),rows:this.gapRows}));`);
  after('const pc = dv.getBigUint64(s + S_PC, true);', `
    const gapRow = {cpu:dv.getUint16(s + S_CPU,true),pid,comm,pc:"0x"+pc.toString(16)};
    if (kind === KIND_KERNEL || kind === KIND_IDLE)
      this.gapRows.push({...gapRow,tier:kind===KIND_IDLE?"idle":"kernel",library:null,offset:null});`);
  const marker = 'const where = proc ===';
  source = replaceOnce(source,marker,`this.gapRows.push({...gapRow,tier:user?TIERS[tier]:"instruction",
      blockPc:"0x"+at.toString(16),component:gapComponent(gapIndex,path,off),
      ...gapSymbol(gapIndex,path,off)});
    `+marker);
  return source+`\nconst gapComponent = ${component}, gapSymbol = ${symbolAt}, gapIndex = ${JSON.stringify(index)};\n`;
}

// kw_prof supplies order per CPU but no wall clock. Interpolate successive
// time samples within that CPU's drain interval. Clip each to the gap,
// preserving fractional weights at the edges. Instruction samples are a
// separate population and must not bias the time distribution.
export function guestSummary(batches, start, end) {
  const pcs = new Map(), modes = new Map(), processes = new Map(), cpus = new Map();
  let samples = 0, instructionSamples = 0;
  const add = (m,k,n) => m.set(k,(m.get(k) ?? 0)+n);
  for (const {started,at,rows} of batches) {
    if (!rows || !(at>started && started<end && at>start)) continue;
    const groups = new Map();
    for (const row of rows) {
      const key = row.cpu+'/'+(row.tier==='instruction');
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(row);
    }
    for (const group of groups.values()) {
      const step = (at-started)/group.length;
      group.forEach((row,i) => {
        const overlap = Math.min(end-started,(i+1)*step)-Math.max(start-started,i*step);
        if (overlap<=0) return;
        const weight = Math.min(1,overlap/step);
        if (row.tier==='instruction') { instructionSamples+=weight; return; }
        const {pid=null,cpu,library=null,offset=null,pc=null,tier} = row;
        const comm = row.comm ?? row.process;
        const mode = tier==='compiled' ? 'WASM dynamic' : tier==='idle' ? 'idle'
          : tier==='kernel' ? 'kernel' : 'user_mode_loop';
        const location = {pid,comm,cpu,library,offset,pc};
        const key = JSON.stringify(location);
        if (!pcs.has(key)) pcs.set(key,{...location,blockPc:row.blockPc,component:row.component,count:0,modes:{}});
        const entry = pcs.get(key);
        entry.count += weight;
        entry.modes[mode] = (entry.modes[mode] ?? 0)+weight;
        add(modes,mode,weight);
        add(processes,comm,weight);
        add(cpus,cpu,weight);
        samples += weight;
      });
    }
  }
  const sorted = map => Object.fromEntries([...map].sort((a,b) => b[1]-a[1]));
  return {samples,instructionSamples,modes:sorted(modes),processes:sorted(processes),cpus:sorted(cpus),
    topPCs:[...pcs.values()].sort((a,b) => b.count-a.count).slice(0,32)};
}

export function stallMetrics({rawSwapsMs,startMs,endMs}) {
  const windowMs = endMs-startMs;
  const stalls = summarizeGaps(rawSwapsMs,[],{windowStartMs:startMs,windowEndMs:endMs,minGapMs:200});
  const totalStallMs200 = stalls.reduce((sum,g) => sum+g.durationMs,0);
  const active = windowMs-totalStallMs200;
  return {totalStallMs200,stallShare:totalStallMs200/windowMs,
    fpsWithoutStalls:active>0 ? round(rawSwapsMs.length*1000/active) : null};
}

export function stallGaps(window,{events=[],pointerSamples=[],timeOrigin=0,profile=[],workers=[],minGapMs=33} = {}) {
  const {turns,origins} = gesturePhase(pointerSamples,window.startMs,window.endMs);
  const gaps = summarizeGaps(window.rawSwapsMs,events,{windowStartMs:window.startMs,windowEndMs:window.endMs,
    minGapMs,reversalsMs:turns.length ? turns : undefined,originsMs:origins});
  for (const gap of gaps) {
    gap.guest = guestSummary(profile,timeOrigin+gap.startMs,timeOrigin+gap.endMs);
    if (workers.length) gap.workers = workerSummary(workers,gap.startMs,gap.endMs);
  }
  return gaps;
}

function workerSummary(workers,startMs,endMs) {
  const result = [];
  for (const {worker,samples,nodes} of workers) {
    if (!samples.length || samples[0].atMs>=endMs || samples.at(-1).atMs<startMs) continue;
    const hits = new Map();
    for (const {id,atMs} of samples) if (atMs>=startMs && atMs<endMs) hits.set(id,(hits.get(id) ?? 0)+1);
    if (!hits.size) continue;
    // Keep parent links for the existing idle classifier. Never persist
    // raw host stacks, URLs or the profile's whole-window hit counts.
    const {leaves,hits:count} = compress([{nodes:nodes.map(n => ({...n,hitCount:hits.get(n.id) ?? 0})),
      startTime:0,endTime:0}]);
    result.push({worker,samples:count,leaves});
  }
  return result;
}

// Tap the same worker sessions used by workerSampler, before compress()
// removes sample times. Only do this on explicitly profiled stall runs.
async function samplingBrowser(browser, context, page, workers) {
  const pageSession = await context.newCDPSession(page);
  let navigationStart;
  try {
    await pageSession.send('Performance.enable');
    const {metrics} = await pageSession.send('Performance.getMetrics');
    navigationStart = metrics.find(m => m.name === 'NavigationStart')?.value;
    assert.ok(navigationStart > 0,'Missing CDP NavigationStart');
  } finally { await pageSession.detach(); }
  return {async newBrowserCDPSession() {
    const session = await browser.newBrowserCDPSession();
    const names = new Map(), sessions = new Map();
    session.on('Target.receivedMessageFromTarget', ({sessionId,message}) => {
      const profile = JSON.parse(message).result?.profile;
      if (profile) workers.push({worker:sessions.get(sessionId),nodes:profile.nodes,
        samples:cdpSamples(profile,navigationStart)});
    });
    return {
      on:(...args) => session.on(...args),
      detach:() => session.detach(),
      async send(method,params) {
        const response = await session.send(method,params);
        if (method === 'Target.getTargets') {
          let cpu = 0, jit = 0;
          for (const t of response.targetInfos) {
            if (t.type !== 'worker') continue;
            const name = t.url.endsWith('/jit-worker.js') ? 'jit-'+jit++ :
              t.url.endsWith('/worker.js') ? 'cpu-0' :
              /^unkernel-cpu\d+$/.test(t.title) ? t.title : 'secondary-'+cpu++;
            names.set(t.targetId,name);
          }
        }
        if (method === 'Target.attachToTarget') sessions.set(response.sessionId,names.get(params.targetId));
        return response;
      },
    };
  }};
}

// These hooks run only on this runner's unminified lab responses. Keep
// sync cache hits, async compiler replies and first calls distinguishable.
export function jitTraceBundle(source,secondary = false) {
  function after(marker,code) {
    source = replaceOnce(source,marker,marker+code);
  }
  if (secondary) {
    const monitor = 'monitor(init.modules, init.cpu,';
    source = replaceOnce(source,monitor,
      `trace30 = init.modules?.frameTrace && (${frameWriter})(init.modules.frameTrace);\n  `+monitor);
  } else {
    after('const traceFrame = system && frameTrace ? frameWriter(frameTrace) : null;', '\n  trace30 = traceFrame;');
    source = replaceOnce(source,'traceFrame && asyncJit ?', 'traceFrame ?');
  }
  // An on-vCPU emitter hands over finished bytes at this boundary. There
  // is no JS clock for its start, so only record completion. Region jobs
  // are emitted and timed in compilerTraceListener instead.
  const asyncHost = source.includes('const compiledRes = compileOrDefer(');
  const marker = asyncHost ? 'function compileOrDefer(bytes, owned, slot, gen, flags = 0) {'
    : 'function compile(bytes, owned = false) {';
  if (!asyncHost) {
    const call = source.match(/const module = mem.buffer instanceof ArrayBuffer \? compile\((view\d*)\) : compile\(\1\.slice\(\), true\);/);
    if (!call) throw Error('Review synchronous JIT request hook');
    const view = call[1];
    source = replaceOnce(source,call[0],`const gen = ++generation30;
      const module = mem.buffer instanceof ArrayBuffer ? compile(${view},false,slot,gen) : compile(${view}.slice(),true,slot,gen);
      const install30 = performance.now();`);
  } else {
    const sync = 'const module = compiledRes instanceof WebAssembly.Module ? compiledRes : compiledRes.module;';
    source = replaceOnce(source,sync,'const install30 = performance.now();\n      '+sync);
    const index = 'this.#big ? BigInt(slot) : slot';
    source = replaceOnce(source,`this.#table.set(${index}, f);`,
      `this.#table.set(${index}, firstExecution(this.#table, ${index}, f, cpu, gen, trace30));`);
  }
  const start = source.indexOf(marker);
  const body = source.slice(start,source.indexOf('\n}',start));
  if (start<0 || !body.includes('new WebAssembly.Module(')) throw Error('Review JIT compiler hook');
  const signature = asyncHost ? marker : 'function compile(bytes, owned = false, slot, gen) {';
  source = replaceOnce(source,body,body.replace(marker,signature+`
  if (trace30 && bytes[0]!==75) trace30("jit.emit", cpu, slot, gen, 0, bytes.length);`)
    .replace(/new WebAssembly\.Module\((bytes|keptBytes)\)/g,'compile30($1,slot,gen)'));
  const table = source.match(/\b(table\d*)\.set\(idx, f\);/)?.[1];
  if (!table) throw Error('Review synchronous JIT install hook');
  source = replaceOnce(source,table+'.set(idx, f);',
    `${table}.set(idx, firstExecution(${table}, idx, f, cpu, gen, trace30));
      trace30?.("jit.install", cpu, slot, gen, 1, 1, performance.now()-install30);`);
  return source+`
var trace30, generation30 = 0;
function compile30(bytes,slot,gen) {
  trace30?.("jit.request",cpu,slot,gen,bytes.length);
  const start = performance.now();
  const module = new WebAssembly.Module(bytes);
  trace30?.("jit.compile",cpu,slot,gen,performance.now()-start,1);
  return module;
}
${firstExecution}
`;
}

// Measure actual worker draws separately from page delivery. Flush a
// small timestamp batch with the JIT counters, never pixel data.
export function phaseBundle(source) {
  const post = source.match(/postMessage\(frame\d*, transfer\d*\);/)?.[0];
  if (!post) throw Error('Review offscreen presentation hook');
  source = replaceOnce(source,post,`presented30.push(performance.timeOrigin + performance.now());
      ${post}`);
  const report = '}, (result, ms, reason) => {\n          reentry = null;';
  source = replaceOnce(source,report,report+`
          reentry30 = result === "resumed" ? "park" : result;
          if (reentry30 === "doorbell" || reentry30 === "park") traceFrame?.("reenter."+reentry30, ms);`);
  const setup = source.match(/\blet activeCpus = [^;]+;/)?.[0]
    ?? 'const traceFrame = system && frameTrace ? frameWriter(frameTrace) : null;';
  source = replaceOnce(source,setup,setup+`
  if (system) setInterval(() => {
    const jit = moduleStats(activeCpus);
    console.log("LABPHASE "+JSON.stringify({at:performance.timeOrigin+performance.now(),
      jit,reenterPath:reentry30,presented:presented30.splice(0)}));
  },100);`);
  return source+'\nconst presented30 = [];\nlet reentry30;\n';
}

export function phaseSnapshot(metrics) {
  if (!metrics) return null;
  const jit = metrics.v27?.jit ?? metrics.jit;
  const opfs = metrics.v27?.opfs ?? metrics.opfs ?? jit?.opfs;
  const v30 = {...jit?.v30,...metrics.v27?.v30,...metrics.v30};
  for (const fields of [jit,metrics.v27,metrics]) for (const [k,v] of Object.entries(fields ?? {}))
    if (/color|^tfUiWait|^reenterPath/i.test(k) && v != null) v30[k] = v;
  return {jit:{...jit},opfs:{...opfsMetrics({jit,opfs}),...opfs},v30};
}

export function phaseDelta(before,after) {
  if (!before || !after) return null;
  function difference(a,b) {
    const result = {};
    for (const [k,v] of Object.entries(b)) {
      if (Number.isFinite(v) && Number.isFinite(a?.[k])) result[k] = v-a[k];
      else if (typeof v==='string' || typeof v==='boolean') result[k] = v;
      else if (v && typeof v==='object' && !Array.isArray(v)) result[k] = difference(a?.[k],v);
    }
    return result;
  }
  return difference(phaseSnapshot(before),phaseSnapshot(after));
}

export function visualSummary(start,end,presented,hashes) {
  const inside = at => at>=start && at<end;
  const presentedFrames = presented?.filter(inside).length ?? null;
  let previous, hashChanges = 0, hashSamples = 0;
  for (const [at,hash] of hashes ?? []) {
    if (at>=end) break;
    if (!inside(at)) continue;
    hashSamples++;
    if (previous != null && previous!==hash) hashChanges++;
    previous = hash;
  }
  const fps = count => round(count*1000/(end-start));
  return {presentedFrames,presentedFps:presentedFrames==null ? null : fps(presentedFrames),
    hashSamples,hashChanges:hashSamples ? hashChanges : null,visualFps:hashSamples ? fps(hashChanges) : null,
    unchangedSamples:hashSamples ? hashSamples-1-hashChanges : null,
    visualVerified:hashChanges>0 && presentedFrames!==0};
}

function observePage({frameTrace,gestureMatrix,enforceFullVm}) {
  if (frameTrace) window.LAB_FRAME_TRACE = '1';
  if (enforceFullVm) window.LAB_ENFORCE_FULL_VM = '1';
  window.__framesMs = [];
  window.__hashes = [];
  window.__pointerSamples = [];
  if (frameTrace || gestureMatrix) ['pointerdown','pointermove','pointerup','pointercancel'].forEach((kind,phase) => {
    addEventListener(kind,e => {
      if (e.target.id === 'screen' && (phase !== 1 || e.buttons))
        window.__pointerSamples.push([performance.now(),phase,e.clientX,e.clientY,
          (performance.timeOrigin+e.timeStamp)-performance.timeOrigin]);
    },{capture:true,passive:true});
  });
  let pending = false, ctx;
  function hash() {
    pending = false;
    try {
      // Read the latest image at most once per browser refresh. Multiple
      // DOM updates before the same paint cannot count as visual motion.
      ctx ??= new OffscreenCanvas(96,144).getContext('2d',{willReadFrequently:true});
      ctx.drawImage(document.querySelector('#screen'),0,0,96,144);
      const rgba = ctx.getImageData(0,0,96,144).data;
      let h = 2166136261;
      for (const byte of rgba) h = Math.imul(h^byte,16777619);
      window.__hashes.push([performance.now(),h>>>0]);
    } catch (e) { window.__hashError = e.name; }
  }
  addEventListener('DOMContentLoaded',() => {
    new MutationObserver(changes => {
      for (const {target,attributeName} of changes) {
        if (target.id!=='screen') continue;
        if (target.dataset.liveGlass) window.__firstGlassMs ??= performance.now();
        if (attributeName!=='data-frames' || !target.dataset.frames) continue;
        window.__framesMs.push(performance.now());
        if (!pending) {
          pending = true;
          requestAnimationFrame(hash);
        }
      }
    }).observe(document.querySelector('#screen').parentNode,
      {subtree:true,attributes:true,attributeFilter:['data-frames','data-live-glass']});
  });
}

export function diagnostics(page,options,captures) {
  const cpu = [], metrics = [], profile = [], workers = [];
  const phases = [], draws = [];
  let trace, collecting = false;
  page.on('pageerror',e => console.error('[pageerror]',e.message));
  page.on('console',message => {
    const text = message.text();
    if (text.startsWith('LABCPU ')) cpu.push(JSON.parse(text.slice(7)));
    else if (text.startsWith('LABMETRICS ')) metrics.push({at:Date.now(),data:JSON.parse(text.slice(11))});
    else if (text.startsWith('LABPHASE ')) {
      const {at,presented,...data} = JSON.parse(text.slice(9));
      phases.push({at,data});
      for (const draw of presented) draws.push(draw);
    }
    else if (collecting && text.startsWith('LABGAP ')) profile.push(JSON.parse(text.slice(7)));
    else if (message.type() === 'error') console.error('[console.error]',text.slice(-400));
  });
  async function drain() {
    if (!options.frameTrace) return;
    // Keep readback between gestures, outside every measured window.
    const part = JSON.parse(await page.evaluate(previous => {
      const {timeOrigin,capacity,total,events} = window.__tabphoneFrameTrace();
      return JSON.stringify({timeOrigin,capacity,total,events:events.filter(e => e.seq>previous)});
    },trace?.total ?? 0));
    trace ??= {...part,events:[]};
    assert.ok(part.timeOrigin===trace.timeOrigin && part.total>=trace.total,'Trace clock changed or reset');
    trace.total = part.total;
    for (const e of part.events) trace.events.push(e);
    trace.dropped = trace.total-trace.events.length;
  }
  async function finish(result,windows,statsEngine,guestProfile) {
    await drain();
    const {timeOrigin,frames,pointerSamples,firstGlassMs,hashes,hashError} = await page.evaluate(() => ({
      timeOrigin:performance.timeOrigin,frames:window.__framesMs,pointerSamples:window.__pointerSamples,
      firstGlassMs:window.__firstGlassMs,hashes:window.__hashes,hashError:window.__hashError}));
    result.timeOrigin = timeOrigin;
    result.hashError = hashError;
    if (Number.isFinite(firstGlassMs)) result.firstGlassMs = firstGlassMs;
    const presented = phases.length ? draws.map(at => at-timeOrigin)
      : trace?.events.filter(e => e.kind==='scanout.hardware').map(e => e.atMs);
    const allWindows = [...Object.values(windows),...result.gestureMatrix ?? []].filter(Boolean);
    const jit = trace && jitSnapshots(trace.events,[result.firstGlassMs,result.homeMs,
      ...allWindows.flatMap(w => [w.startMs,w.endMs])]);
    const snapshot = ms => {
      if (!Number.isFinite(ms)) return null;
      const before = row => row.at<=timeOrigin+ms;
      const fast = phases.findLast(before), slow = metrics.findLast(before);
      const sample = fast ?? slow;
      if (!sample && !jit) return null;
      const data = {...slow?.data,...fast?.data};
      if (fast?.data.jit && data.v27?.jit) data.v27 = {...data.v27,jit:{...data.v27.jit,...fast.data.jit}};
      const phase = phaseSnapshot(data);
      if (jit) phase.jit.trace = jit.get(ms);
      return {boundaryMs:ms,atMs:sample ? sample.at-timeOrigin : null,
        lagMs:sample ? timeOrigin+ms-sample.at : null,...phase};
    };
    result.phases = {firstGlass:snapshot(result.firstGlassMs),home:snapshot(result.homeMs)};
    result.visualFailures = [];
    if (guestProfile) result.guestTiming = 'Estimated from ordered per-CPU samples within each kw_prof drain';
    const turns = pointerTurns(pointerSamples);
    const delivered = trace ? deliveredTurns(pointerSamples,trace.events) : null;
    function summarize({startMs,endMs,...details},name) {
      const win = {...summarizeWindow(frames,startMs,endMs,turns,trace?.events,delivered),...details};
      if (!options.frameTrace && !options.gestureMatrix) win.gapsNearReversal = win.reversalsMs = null;
      const inside = b => b.at>=timeOrigin+startMs && b.at<timeOrigin+endMs;
      const c = cpu.filter(inside), m = metrics.filter(inside);
      if (m.length>=2) win.counters = {durationMs:m.at(-1).at-m[0].at,...counterDelta(m[0].data,m.at(-1).data)};
      if (c.length>=2) {
        win.cpuSampleMs = c.at(-1).at-c[0].at;
        const first = c[0], last = c.at(-1);
        win.cpuSpanMs = [first.at-timeOrigin,last.at-timeOrigin];
        win.v26stats = delta26(first.cpu.v26stats,last.cpu.v26stats);
        if (statsEngine) win.v27stats = v27Delta(c.map(b => b.cpu.v27stats));
      }
      if (statsEngine) {
        assert.ok(win.v26stats && win.v27stats,'Missing stable diagnostic samples for '+name);
        win.v30stats = v30Delta(c.map(b => ({...b.cpu.v27stats,counters:b.cpu.v30stats})));
        if (process.env.LAB_ENGINE==='v30stats') assert.ok(win.v30stats,'Missing v30stats for '+name);
        const summary = win.v30stats ?? {jitFp:win.v27stats.jitFp,opHist:win.v27stats.jitFpOpcodes.slice(0,10)};
        console.log(win.v30stats ? '[v30stats]' : '[v29stats]',name,JSON.stringify(summary));
      }
      const before = snapshot(startMs), after = result.phases[name] = snapshot(endMs);
      win.phaseDelta = phaseDelta(before,after);
      if (before && after) win.phaseSpanMs = [before.atMs,after.atMs];
      Object.assign(win,stallMetrics(win),visualSummary(startMs,endMs,presented,hashes));
      if (!win.visualVerified) result.visualFailures.push(name);
      // Keep v26's DOM FPS intact. The independently observed rate is
      // limited by both the number of draws and visible changes.
      win.verifiedFps = win.presentedFps==null || win.visualFps==null ? null
        : Math.min(win.fps,win.presentedFps,win.visualFps);
      if (options.stallProfile) {
        win.stallProfile = stallGaps(win,{events:trace.events,pointerSamples,timeOrigin,profile,workers,minGapMs:options.gapMs});
        console.log('[frames]',name,JSON.stringify({dom:win.frames,presented:win.presentedFrames,
          changes:win.hashChanges,verifiedFps:win.verifiedFps,gaps:win.stallProfile.length,
          stallShare:win.stallShare,fpsWithoutStalls:win.fpsWithoutStalls}));
      }
      return win;
    }
    for (const [name,window] of Object.entries(windows)) result[name] = window ? summarize(window,name) : null;
    if (result.gestureMatrix) result.gestureMatrix = result.gestureMatrix.map((w,i) => summarize(w,"matrix"+i));
    result.stopwatchAnalog60Hz = result.stopwatchAnalog30Hz;
    result.iosCadenceNote = iosCadenceNote;
    if (trace) {
      assert.equal(trace.timeOrigin,timeOrigin,'Trace is from another page');
      result.frameTrace = 'frame-trace.json';
      result.traceDropped = trace.dropped;
      result.traceEventCounts = {};
      for (const {kind} of trace.events) result.traceEventCounts[kind] = (result.traceEventCounts[kind] ?? 0)+1;
      writeFileSync(resolve(captures,result.frameTrace),JSON.stringify(trace));
    }
    const save = (name,rows) => {
      // Matrix profiles can contain millions of samples. Bound the
      // transient JSON string even for a long capture.
      for (let i=0;i<rows.length;i+=256) {
        const chunk = rows.slice(i,i+256).map(r => JSON.stringify(r)).join('\n')+'\n';
        writeFileSync(resolve(captures,name),chunk,{flag:i ? 'a' : 'w'});
      }
      return name;
    };
    if (phases.length) result.phaseSamples = save('phases.jsonl',phases);
    if (cpu.length) result.cpuSamples = save('cpu.jsonl',cpu);
    if (guestProfile) {
      assert.ok(profile.length,'No kw_prof drains received from the lab worker');
      result.guestProfile = save('profile.jsonl',profile);
    }
  }
  return {workers,drain,finish,latest:() => metrics.at(-1)?.data,
    latestCpu:() => cpu.at(-1)?.cpu, collect:on => { collecting = on; }};
}

// The pinned server's "stats" switch requires two extra public exports.
// Use its v29 release validation (including the SHA file) for the private
// table-based reader. Never change which engine the actual run reports.
async function originFor(pkgDir,options) {
  if (pkgDir) return startOrigin(pkgDir,options);
  const stable = options.warmOpfs || options.instantBoot;
  if (stable) {
    const feature = options.warmOpfs ? 'LAB_OPFS_JIT' : 'LAB_OPFS_CKPT';
    process.env[feature] ??= '1';
    assert.equal(process.env[feature],'1','Restart mode requires '+feature+'=1');
  }
  const engine = process.env.LAB_ENGINE;
  const local = ['v29stats','v30stats','v30','v30dev'].includes(engine);
  let lab;
  if (local) process.env.LAB_ENGINE = 'v29';
  try { lab = await import('./server.mjs'); } finally { if (local) process.env.LAB_ENGINE = engine; }
  if (local) {
    lab.paths['unkernel-system'] = 'engine-'+engine+'.wasm';
    if (process.env.LAB_OFFVCPU_EMIT==='1') lab.paths['jit-emitter'] = 'jit-emitter-'+engine+'.wasm';
  }
  async function traced() {
    const {assets} = await lab.bundle();
    const entry = 'web-cpu-entry.js';
    assets.set(entry,Buffer.from(jitTraceBundle(Buffer.from(assets.get(entry)).toString(),true)));
    return (await import('./relay/host.mjs')).tracedLabSite(assets);
  }
  const site = options.frameTrace ? await traced() : await lab.serve();
  const url = new URL(site.url), {server} = site;
  async function close() {
    const closed = once(server,'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
  if (stable) {
    await close();
    server.listen(41926,'127.0.0.1');
    await once(server,'listening');
    url.port = '41926';
  }
  return {url:url.href,close};
}

async function strokePixels(page, png) {
  return Uint8Array.from(await page.evaluate(async data => {
    const image = await createImageBitmap(new Blob([Uint8Array.fromBase64(data)], {type:'image/png'}));
    const ctx = new OffscreenCanvas(96,144).getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0,image.height*.12,image.width,image.height*.64, 0,0,96,144);
    image.close();
    return Array.from(ctx.getImageData(0,0,96,144).data).filter((_,i) => i%4 !== 3);
  }, png.toString('base64')));
}

async function saveCheckpoint(page) {
  const started = Date.now();
  await page.locator('#snapshot').evaluate(el => el.click());
  await page.waitForFunction(() => {
    const s = document.querySelector('#screen').dataset;
    return s.checkpoint === 'saved' || /^(Run failed|Save failed)/.test(document.querySelector('#status').textContent);
  }, null, {timeout:180000});
  const persisted = await page.locator('#screen').getAttribute('data-opfs-persisted');
  assert.equal(persisted, '1', 'Checkpoint was not persisted to OPFS: ' + await page.innerText('#status'));
  return {checkpointPersisted:true, saveMs:Date.now()-started};
}

const stamp = page => page.evaluate(() => performance.now());
const windowAt = (startMs, duration, details) => ({startMs,endMs:startMs+duration,...details});
const round = n => +n.toFixed(2);

async function boot(page,origin,pkgDir,first,options,captures,diag,prepareSampler) {
  await page.goto(origin.url);
  const resumed = !!first && options.instantBoot;
  const profileId = await page.evaluate(fresh => {
    if (fresh) localStorage.setItem('tabphone-bench-profile',crypto.randomUUID());
    return localStorage.getItem('tabphone-bench-profile');
  },!first);
  assert.ok(profileId && (!first || first.profileId === profileId),'Browser profile lost on restart');
  const session = {origin:new URL(page.url()).origin,profileId,
    browserVersion:page.context().browser().version(),cache:await page.evaluate(jitCache)};
  if (first && options.warmOpfs) assert.ok(session.cache.payloadBytes>0,'Missing warm cache');
  if (!pkgDir) {
    await page.selectOption('#guest','0.3.1');
    await page.selectOption('#mode','boot');
  }
  if (options.instantBoot) {
    if (!first) await page.locator('#instantBoot').evaluate(el => { if (!el.checked) el.click(); });
    assert.ok(await page.isChecked('#instantBoot'),'Instant Boot preference was not preserved');
  }
  const selected = Date.now();
  await page.setInputFiles('#files',['rootfs.img','data.img'].map(f => resolve('../inputs',f)));
  if (!resumed) await page.click('#start');
  const start = resumed ? selected : Date.now();
  if (options.frameTrace) await page.waitForFunction(() => typeof window.__tabphoneFrameTrace === 'function');
  let nextWake = 0, nextSwipe = 0, firstGlass, firstGlassMs, swipedAt, vm;
  while (Date.now()-start < Number(process.env.BOOT_MS || 360000)) {
    await page.waitForTimeout(600);
    const t = (Date.now()-start)/1000;
    const ds = await page.evaluate(() => ({...document.querySelector('#screen').dataset}));
    assert.notEqual(await page.innerText('#status'),'Run failed',ds.error || 'Run failed');
    if (ds.gpuError) assert.fail(ds.gpuError);
    vm = ds.vm ? JSON.parse(ds.vm) : diag.latest()?.vm ?? vm;
    if (vm) checkGuestVm(vm,options.enforceFullVm);
    if (vm && resumed) assert.equal(vm.restored,true,'Instant Boot fell back to cold boot');
    if (ds.power === 'off' && t>=nextWake) {
      await page.click('[data-key="48"]');
      nextWake = t+12;
    }
    if (!ds.frames) continue;
    assert.equal(ds.backend?.toLowerCase(),'webgpu','Expected OffscreenCanvas WebGPU');
    if (ds.liveGlass && firstGlass==null) {
      firstGlass = t;
      firstGlassMs = await stamp(page);
    }
    if (!ds.liveGlass && !(resumed && vm?.restored && ds.checkpoint === 'running')) continue;
    const grid = await gridState(page);
    if ((grid.icons && grid.wallpaper) || await stockScreen(page,'home')) {
      checkGuestVm(vm,options.enforceFullVm);
      const homeMs = await stamp(page);
      await page.locator('#screen').screenshot({path:resolve(captures,'home-offscreen.png')});
      return {...session,vm,homeMs,firstGlassMs,homeSec:round(t),firstGlassSec:firstGlass==null ? null : round(firstGlass),swipedAt};
    }
    if (t>=nextSwipe && ds.power !== 'off' && (grid.locked || await stockScreen(page,'lock') || t-firstGlass>45)) {
      diag.collect(true);
      const sampler = vm && await prepareSampler(vm);
      await sampler?.start('unlockAnim');
      swipedAt = await page.evaluate(() => {
        const now = performance.now();
        document.querySelector('#swipe').click();
        return now;
      });
      nextSwipe = t+30;
      await page.waitForTimeout(1600);
      await sampler?.stop();
    }
  }
  await page.locator('#screen').screenshot({path:resolve(captures,'timeout-boot.png')});
  assert.fail('Timed out waiting for Home Screen');
}

async function gestures(page,result,options,captures,diag,sampler,primer) {
  const box = await page.locator('#screen').boundingBox();
  const point = (x,y) => [box.x+box.width*x,box.y+box.height*y];
  const click = (x,y) => page.mouse.click(...point(x,y));
  const move = (x,y) => page.mouse.move(...point(x,y));
  const wait = ms => page.waitForTimeout(ms);
  const capture = name => page.locator('#screen').screenshot({path:resolve(captures,name+'-offscreen.png')});
  diag.collect(true);
  const telemetry = result.telemetry = {};
  const windows = {unlockAnim:result.swipedAt ? windowAt(result.swipedAt+100,1500) : null};
  async function open(screen,action,timeout = 60000) {
    const start = Date.now();
    await action();
    while (Date.now()-start<timeout) {
      await wait(30);
      if ((screen==='home' && (await gridState(page)).icons) || await stockScreen(page,screen)) return Date.now()-start;
    }
    if (screen==='panel') return null;
    assert.fail('Timed out waiting for '+screen);
  }
  const home = () => open('home',() => page.click('#swipe'),45000);
  const openSettings = () => open('settings',() => click(.615,.697));
  async function positionSettings() {
    await dragScreen(page,[.50,.72],[.50,.36]);
    await wait(700);
  }

  result.clockMs = await open('clock',() => click(.615,.466));
  await wait(1200);
  result.stopwatchMs = await open('stopwatch',() => click(.605,.925));
  await wait(600);
  await click(.81,.505);
  await wait(2200);
  assert.equal(await stopwatchFace(page),'digital','Expected the running Digital face');
  async function handsOff(face,duration) {
    await sampler?.start('stopwatch-'+face);
    const startMs = await stamp(page);
    await wait(duration);
    const endMs = await stamp(page);
    await sampler?.stop();
    return {startMs,endMs,face};
  }
  windows.stopwatchDigital = await handsOff('digital',4000);
  let swipeTry = 0;
  const swipes = await swipeAnalog(page, async p => {
    swipeTry++;
    const face = await stopwatchFace(p);
    if (face !== 'analog') {
      await capture('stopwatch-swipe-' + swipeTry);
      console.log('[stopwatch] attempt', swipeTry, 'face=', face);
    }
    return face;
  });
  const before = diag.latest();
  windows.stopwatchAnalog30Hz = {...await handsOff('analog',5000),swipes,iosCadenceNote};
  telemetry.analogStopwatch = diffMetrics(before,diag.latest());
  await diag.drain();
  await capture('stopwatch-analog');
  assert.equal(await stopwatchFace(page),'analog','Lost Analog during measurement');
  await dragScreen(page,[.18,.30],[.82,.30]);
  await wait(400);
  await click(.81,.505);
  await wait(400);
  result.returnMs = await home();
  await wait(1200);

  // The Settings windows share a single continuous drag. Start profiling
  // before pointerdown so Cold is covered without stopping at the split.
  async function vertical(label,x,from,travel,duration,period) {
    const before = diag.latest();
    await move(x,label==='controlCenter' ? .48 : from);
    await sampler?.start(label);
    const start = await stamp(page);
    await page.mouse.down();
    const began = performance.now();
    let warm;
    try {
      let elapsed;
      while ((elapsed = performance.now()-began)<duration) {
        if (label==='settings' && warm===undefined && elapsed>=5500) warm = await stamp(page);
        const progress = 1-Math.abs(1-2*(elapsed%period)/period);
        await move(x,from-travel*progress);
        await wait(4);
      }
      if (label!=='controlCenter') {
        await move(x,from);
        await wait(label==='settings' ? 120 : 350);
      }
    } finally {
      await page.mouse.up();
      await sampler?.stop();
    }
    await wait(400);
    const telemetry = diffMetrics(before,diag.latest());
    await diag.drain();
    return {start,warm,telemetry};
  }
  result.controlCenterMs = await open('panel',() => dragScreen(page,[.85,.04],[.85,.48]),25000);
  windows.controlCenterDrag5s = null;
  if (result.controlCenterMs!==null) {
    await wait(800);
    const cc = await vertical('controlCenter',.605,.50,.14,5600,1400);
    windows.controlCenterDrag5s = windowAt(cc.start+400,5000);
    telemetry.controlCenter = cc.telemetry;
    await capture('cc-glass');
    await home();
    await wait(1200);
  }

  result.settingsMs = result.settingsColdLaunchMs = await openSettings();
  await wait(1000);
  await positionSettings();
  const settings = await vertical('settings',.50,.66,.34,11000,1600);
  windows.settingsScrollCold5s = windowAt(settings.start+400,5000);
  windows.settingsScrollWarm5s = settings.warm ? windowAt(settings.warm,5000) : null;
  telemetry.settingsScroll = settings.telemetry;
  await capture('settings-scroll');
  await home();
  await wait(2600);

  // Verify a settled screen twice. Never relabel a failed drag based on
  // where it happened to land, or assume a missing grid means Today View.
  async function requireScreen(expected, label) {
    const deadline = performance.now() + 5000;
    let actual, consecutive = 0;
    do {
      actual = await homeScreen(page);
      consecutive = actual === expected ? consecutive + 1 : 0;
      if (consecutive === 2) return actual;
      await wait(150);
    } while (performance.now() < deadline);
    await page.locator('#screen').screenshot({ path: resolve(captures, label + '-mismatch.png') });
    assert.fail(`${label} expected settled ${expected}, last screen was ${actual}`);
  }
  const yDrag = box.y + box.height * 0.78;
  const moveX = x => page.mouse.move(box.x + box.width * x, yDrag);
  async function homeDrag(label, screen, from, travel, duration, period, {matrix = false} = {}) {
    const startScreen = await requireScreen(screen, label + '-start');
    const beforePng = await page.screenshot({clip:box});
    await moveX(from);
    await sampler?.start(label);
    const before = diag.latest();
    const start = await page.evaluate(() => performance.now());
    await page.mouse.down();
    const began = performance.now();
    let sample;
    try {
      let elapsed;
      let lastX = from;
      while ((elapsed = performance.now() - began) < duration) {
        const progress = 1 - Math.abs(1 - 2 * (elapsed % period) / period);
        lastX = from - travel * progress;
        await moveX(lastX);
        await wait(4);
      }
      // Push to stroke apex outside the measured window at normal outward speed (~period/2)
      // to verify real page displacement without adding screenshot readback jitter inside the window.
      const apexX = from - travel;
      const apexStepMs = Math.max(20, Math.round(Math.min(900, period / 2) / 18));
      for (let i = 1; i <= 18; i++) {
        await moveX(lastX + (apexX - lastX) * (i / 18));
        await wait(apexStepMs);
      }
      await wait(220);
      const beforePix = await strokePixels(page, beforePng);
      let midPng = await page.screenshot({clip:box});
      for (let retry = 0; retry < 2; retry++) {
        const midPix = await strokePixels(page, midPng);
        if (strokeMovement(beforePix, midPix, beforePix).pageMoved) break;
        // SpringBoard can still be exiting a Page-1 right-edge stall right after the loop;
        // nudge gently around apexX (outside the measured window) so the displaced frame lands.
        await moveX(Math.max(0.08, apexX - 0.03));
        await wait(220);
        await moveX(apexX);
        await wait(260);
        midPng = await page.screenshot({clip:box});
      }
      sample = {png: midPng, atMs: performance.now() - began};
      lastX = apexX;
      // Ease back slowly outside the measured interval with zero release velocity
      // so Page 1 is never flung into Today View on fast or slow guests.
      for (let i = 1; i <= 24; i++) {
        await moveX(lastX + (from - lastX) * (i / 24));
        await wait(35);
      }
      await wait(550);
    } finally {
      await page.mouse.up();
      await sampler?.stop();
    }
    await wait(1000);
    const after = diag.latest();
    const endScreen = matrix ? await homeScreen(page) : await requireScreen(screen, label + '-end');
    if (matrix && endScreen !== screen) {
      await switchHomeScreen(screen, 0.88, 0.12);
    }
    await capture(label);
    assert.ok(sample, 'Missed Home mid-stroke sample');
    const afterPng = await page.screenshot({clip:box});
    const movement = strokeMovement(...await Promise.all([beforePng,sample.png,afterPng].map(png => strokePixels(page,png))));
    movement.strokeSampleMs = round(sample.atMs);
    movement.readbackOverlapsWindow = false;
    if (!movement.pageMoved) {
      console.error('[bench] No verified Home displacement', label, movement);
      writeFileSync(resolve(captures,label+'-mid.png'),sample.png);
    }
    await diag.drain();
    return {start, startScreen, endScreen, movement, telemetry:diffMetrics(before,after)};
  }

  async function switchHomeScreen(target, fromX, toX) {
    for (let attempt = 1; attempt <= 4; attempt++) {
      if (await homeScreen(page) === target) return;
      const ySw = box.y + box.height * (attempt % 2 === 1 ? 0.78 : 0.50);
      await page.mouse.move(box.x + box.width * fromX, ySw);
      await page.mouse.down();
      for (let i = 1; i <= 10; i++) {
        const f = i / 10;
        await page.mouse.move(box.x + box.width * (fromX + (toX - fromX) * f), ySw);
        await wait(16);
      }
      await page.mouse.up();
      await wait(1600);
      if (await homeScreen(page) === target) return;
    }
  }

  for (const [label,screen,from,travel,duration,period] of [
    ['homeIntraPan','page1',.74,.30,5400,options.intraPeriodMs],
    ['homePage1Drag','page1',.86,.61,9000,1800],
    ['homeTodayDrag','today',.86,.61,9000,1800],
  ]) {
    if (screen==='today') await switchHomeScreen(screen,.12,.90);
    const {start,startScreen,endScreen,movement,telemetry:diff} = await homeDrag(label,screen,from,travel,duration,period);
    const intra = label==='homeIntraPan';
    windows[label+(intra?'5s':'8s')] = windowAt(start+(intra?400:500),intra?5000:8000,
      {startScreen,endScreen,...movement});
    telemetry[label] = diff;
  }
  const metrics = diag.latest(), cpu = diag.latestCpu();
  const {jitFpSlots,...totals} = cpu?.v27stats ?? {};
  result.finalMetrics = metrics ? {jit:metrics.jit,gpu:metrics.gpu,opfs:metrics.opfs,v26stats:cpu?.v26stats,
    v27stats:jitFpSlots ? totals : null} : null;
  result.v27 = {};
  for (const group of ['jit','gpu','metal','direct','opfs','io','shaders','pipelines','manifest','overlay','input','v27']) {
    const values = metrics?.[group] ?? (group==='opfs' ? metrics?.jit?.opfs : undefined);
    const fields = Object.entries(values ?? {}).filter(([,n]) => Number.isFinite(n));
    if (fields.length) result.v27[group] = Object.fromEntries(fields);
  }
  result.opfs = {...opfsMetrics(metrics),atStart:result.cache,atEnd:await page.evaluate(jitCache)};
  if (options.warmOpfs && !primer) {
    const o = result.opfs;
    o.hitsVerified = o.uniqueHits>0;
    o.deliveriesVerified = o.deliveries>0;
    o.warmReuseVerified = o.hitsVerified && o.deliveriesVerified;
  }
  if (options.gestureMatrix && !primer) {
    await switchHomeScreen('page1',.88,.12);
    result.gestureMatrix = [];
    for (const spec of gestureMatrix().sort((a,b) => a.axis.localeCompare(b.axis))) {
      const label = [spec.axis,spec.reversalPeriodMs,spec.variant].join('-');
      if (spec.axis==='home') {
        const {start,movement,telemetry,...screens} = await homeDrag(label,'page1',spec.from,spec.travel,9000,spec.periodMs,{matrix:true});
        result.gestureMatrix.push(windowAt(start+500,8000,{...spec,...movement,telemetry,...screens}));
      } else {
        if (result.gestureMatrix.at(-1)?.axis!=='settings') {
          await click(.615,.697);
          await wait(1500);
          for (let i=0;i<10 && !await stockScreen(page,'settings');i++) {
            await dragScreen(page,[.5,.3],[.5,.85]);
            await wait(650);
          }
          assert.ok(await stockScreen(page,'settings'),'Unverified Settings matrix start');
          await positionSettings();
        }
        const {start,telemetry} = await vertical(label,.5,spec.from,spec.travel,9000,spec.periodMs);
        result.gestureMatrix.push(windowAt(start+500,8000,{...spec,telemetry}));
      }
    }
    await home();
    await wait(1500);
  }
  if (options.probeHomeX && !primer) {
    await switchHomeScreen('page1',.88,.12);
    await requireScreen('page1','home-probe-start');
    await moveX(.86);
    await page.mouse.down();
    try {
      for (const x of [.7,.5,.3]) {
        await page.mouse.move(...point(x,.78),{steps:10});
        await wait(200);
        await capture('home-page1-x'+x);
      }
      await page.mouse.move(...point(.86,.78),{steps:20});
      await wait(300);
    } finally { await page.mouse.up(); }
  }
  diag.collect(false);
  return windows;
}

async function measure({chromium,options,pkgDir,profile,captures,first}) {
  const engine = process.env.LAB_ENGINE;
  const statsEngine = ['v27stats','v29stats','v30stats'].includes(engine);
  const guestProfile = options.stallProfile && (process.env.LAB_PROFILE==='1' || process.env.LAB_ACTIVITY==='1');
  const cdp = process.env.LAB_CDP_PROFILE==='1' || (guestProfile && process.env.LAB_CDP_PROFILE!=='0');
  if (pkgDir && (statsEngine || guestProfile)) throw Error('Use the lab server for diagnostic kernels and guest profiling');
  mkdirSync(captures,{recursive:true});
  const origin = await originFor(pkgDir,options);
  let context, sampler;
  try {
    context = await chromium.launchPersistentContext(profile,{channel:'chromium',chromiumSandbox:true,timeout:140000,
      viewport:{width:1290,height:908},args:(process.env.LAB_CHROMIUM_ARGS || '').trim().split(/\s+/).filter(Boolean)});
    const page = context.pages()[0] ?? await context.newPage();
    if (!pkgDir) {
      const stages = guestProfile ? symbolIndex() : {};
      await context.route(origin.url+'{worker,diagnostic}.js',async route => {
        const response = await route.fetch();
        let body = await response.text();
        body = phaseBundle(body);
        if (options.frameTrace) body = jitTraceBundle(body);
        if (statsEngine) body = statsBundle(body);
        else if (engine==='v26stats') body = bundle26(body);
        if (guestProfile) body = profileBundle(body,stages);
        await route.fulfill({response,body});
      });
    }
    let kernelPath;
    page.on('response',r => {
      if (r.ok() && ['unkernel-system','unkernel'].some(k => r.url()===origin.url+k))
        kernelPath = r.url().slice(origin.url.length);
    });
    const diag = diagnostics(page,options,captures);
    await page.addInitScript(observePage,options);
    const cdpProfile = [];
    async function prepareSampler(vm) {
      if (cdp && !sampler) {
        const browser = context.browser();
        const host = options.stallProfile ? await samplingBrowser(browser,context,page,diag.workers) : browser;
        sampler = await workerSampler(host,origin.url,vm.cpus,rec => cdpProfile.push(rec));
      }
      return sampler;
    }
    const session = await boot(page,origin,pkgDir,first,options,captures,diag,prepareSampler);
    const {vm} = session;
    const restart = first ? verifyRestart(first,session,vm,options) : null;
    await page.waitForTimeout(3500);
    if (!first && options.instantBoot) {
      // The checkpoint primer never enters gestures(). Keep its cold
      // snapshots so a restore at Home still has a firstGlass baseline.
      await diag.finish(session,{},false,false);
      writeFileSync(resolve(captures,'boot-phases.json'),JSON.stringify(session.phases,null,2));
      return {...session,...await saveCheckpoint(page)};
    }
    await diag.drain();
    const result = {...session,...restart,options,offscreenDirectGpu:true,cpus:vm.cpus,ramMiB:vm.ramMiB,
      mode:!first ? 'cold' : options.instantBoot ? 'instant-boot' : 'warm-opfs',
      package:pkgDir || 'lab-server',engine:engine || 'stock',
      versionBadge:await page.locator('#appVersion').innerText().catch(() => '')};
    if (cdp) {
      await prepareSampler(vm);
      result.cdpProfile = cdpProfile;
    }
    const primer = options.warmOpfs && !first;
    const windows = await gestures(page,result,options,captures,diag,sampler,primer);
    await diag.finish(result,windows,statsEngine,guestProfile);
    if (first?.phases) result.coldBootPhases = first.phases;
    session.phases = {firstGlass:result.phases.firstGlass,home:result.phases.home};
    const finalVm = await page.locator('#screen').getAttribute('data-vm');
    if (finalVm) {
      const parsedFinalVm = JSON.parse(finalVm);
      const shape = (v) => { const c = {...v}; delete c.reenterPath; delete c.reenterMs; return c; };
      assert.deepEqual(shape(parsedFinalVm),shape(vm),'VM changed during the benchmark');
      result.vm = parsedFinalVm;
    }
    assert.ok(kernelPath,'Did not observe kernel fetch');
    const response = await fetch(origin.url+kernelPath);
    assert.ok(response.ok,'Unable to verify kernel');
    let kernel = new Uint8Array(await response.arrayBuffer());
    if (kernelPath==='unkernel' && vm.cpus>1) {
      const {smpKernelFromBundle} = await import('./vendor/js/core/kpatch.ts');
      kernel = await smpKernelFromBundle(kernel) ?? kernel;
    }
    session.kernelSha256 = createHash('sha256').update(kernel).digest('hex');
    if (first?.kernelSha256) assert.equal(session.kernelSha256,first.kernelSha256,'Kernel changed on restart');
    Object.assign(result,wasmTypes(kernel),suiteChecks(result),{kernelSha256:session.kernelSha256});
    if (result.visualFailures.length) result.valid = false;
    for (const field of ['memoryType','tableType']) if (vm[field]) assert.equal(vm[field],result[field]);
    writeFileSync(resolve(captures,'fps-results.json'),JSON.stringify(result,null,2));
    console.log('[bench]',result.mode,{captures,vm,valid:result.valid,iosCadenceNote});
    if (!primer) assert.ok(result.valid,'Invalid FPS windows '+[...result.missingWindows,...result.invalidStrokes,...result.visualFailures].join(', '));
    return session;
  } finally {
    await sampler?.close().catch(() => {});
    try { await context?.close(); } finally { await origin.close(); }
  }
}

async function main() {
  process.chdir(fileURLToPath(new URL('.',import.meta.url)));
  const env = process.env, options = benchOptions(process.argv.slice(2),env);
  if (!env.LAB_PACKAGE && env.LAB_VISITOR!=='1') env.LAB_TELEMETRY ??= '1';
  if (['v26stats','v27stats','v29stats','v30stats','v30','v30dev'].includes(env.LAB_ENGINE)) {
    env.LAB_JIT_BUDGET ??= '262144';
  }
  if (options.stallProfile && !env.LAB_PACKAGE && env.LAB_VISITOR!=='1') {
    if (env.LAB_PROFILE!=='1') env.LAB_ACTIVITY ??= '1';
    if (env.LAB_ACTIVITY==='1') env.LAB_TIMELINE ??= '1';
    env.LAB_CDP_SPLIT_LOOP ??= '1';
  }
  const {chromium} = await import('playwright-core');
  const captures = resolve(env.LAB_CAPTURES || 'tmp/v30-fps');
  const pkgDir = env.LAB_PACKAGE ? resolve(env.LAB_PACKAGE) : null;
  await experiment(options,captures,args => measure({...args,chromium,options,pkgDir}));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
