// SPDX-License-Identifier: AGPL-3.0-only
// Local diagnostic runner. --stall-profile enables the frame trace. Add
// LAB_ACTIVITY=1 or LAB_PROFILE=1 for kw_prof and LAB_CDP_PROFILE=1 for V8.
// Keep captures private. Profiled runs include guest instruction addresses.
import assert from 'node:assert/strict';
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
import {benchOptions as options27, experiment, startOrigin, verifyRestart, jitCache, opfsMetrics,
  gestureMatrix, homeScreen, strokeMovement, pointerTurns, deliveredTurns, summarizeWindow,
  wasmTypes, counterDelta, diffMetrics, suiteChecks, v26Stats, statsBundle as bundle26,
  statsDelta as delta26} from './bench-fps-v27.mjs';

export const iosCadenceNote = 'iOS MobileTimerSupport CADisplayLink setFrameInterval:2 (30 Hz cap)';
const stallWindows = ['settingsScrollCold5s', 'settingsScrollWarm5s', 'homeIntraPan5s',
  'homePage1Drag8s', 'homeTodayDrag8s'];

export function benchOptions(args = [], env = {}) {
  const stallProfile = args.includes('--stall-profile') || env.LAB_STALL_PROFILE === '1';
  const base = options27(args.filter(a => a !== '--stall-profile'), env);
  return {...base, stallProfile, frameTrace:base.frameTrace || stallProfile};
}

// Geometry in the stock 302 x 652 #screen clip, independent of DPR. Refuse
// ambiguous frames (including a swipe in progress) instead of guessing.
export function classifyStopwatchFace({width, height, data}) {
  assert.ok(width * height * 4 === data.length && width > 0 && height > 0, 'Expected RGBA pixels');
  function pixel(x,y) {
    return 4 * (Math.floor(y * height / 652) * width + Math.floor(x * width / 302));
  }
  function white(x,y) {
    const p = pixel(x,y);
    return Math.min(data[p],data[p+1],data[p+2]);
  }
  function dot(x) {
    let peak = 0;
    for (let i=x-3;i<=x+3;i++) for (let j=330;j<=337;j++) peak = Math.max(peak,white(i,j));
    return peak;
  }
  const left = dot(144), right = dot(157);
  if (Math.max(left,right) < 190 || Math.min(left,right) < 40 || Math.abs(left-right) < 54) return 'unknown';
  // Minute ticks lie in a narrow annulus. A large digital readout only
  // intersects this annulus at its left and right edges.
  let ticks = 0, hand = 0, digits = 0;
  for (let k=0;k<60;k++) {
    const a = k*Math.PI/30;
    for (let r=95;r<=105;r++) {
      if (white(151 + r*Math.sin(a),153 + r*Math.cos(a)) > 60) { ticks++; break; }
    }
  }
  for (let y=50;y<257;y++) for (let x=47;x<255;x++) {
    const p = pixel(x,y);
    if (data[p]>140 && data[p]>data[p+1]+45 && data[p+1]>data[p+2]+30) hand++;
    if (y>=127 && y<=179 && white(x,y)>150) digits++;
  }
  if (right>left && ticks>=35 && hand>=24) return 'analog';
  if (left>right && ticks<15 && digits>300) return 'digital';
  return 'unknown';
}

export async function stopwatchFace(page) {
  const png = await page.locator('#screen').screenshot();
  const clip = await page.evaluate(async data => {
    const image = await createImageBitmap(new Blob([Uint8Array.fromBase64(data)], {type:'image/png'}));
    const w = image.width, h = image.height;
    const ctx = new OffscreenCanvas(w,h).getContext('2d');
    ctx.drawImage(image,0,0,w,h);
    image.close();
    return {width:w,height:h,data:Array.from(ctx.getImageData(0,0,w,h).data)};
  }, png.toString('base64'));
  return classifyStopwatchFace(clip);
}

async function flickScreen(page, from, to) {
  const b = await page.locator('#screen').boundingBox();
  const point = f => [b.x + b.width * (from[0] + (to[0] - from[0]) * f),
    b.y + b.height * (from[1] + (to[1] - from[1]) * f)];
  await page.mouse.move(...point(0));
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(...point(i / 10));
    await page.waitForTimeout(18);
  }
  await page.mouse.up();
}

export async function swipeAnalog(page, read = stopwatchFace, drag = flickScreen) {
  const sweeps = [[[.84,.30],[.16,.30]],[[.84,.25],[.16,.25]],[[.82,.35],[.18,.35]]];
  let face;
  for (let attempt=1; attempt<=sweeps.length; attempt++) {
    await drag(page,...sweeps[attempt-1]);
    await page.waitForTimeout(2200);
    face = await read(page);
    if (face === 'analog') return attempt;
  }
  assert.fail('Stopwatch failed to reach analog after three swipes, last face was ' + face);
}

// These functions are also serialized into the diagnostic worker. Keep the
// per-vCPU slots until subtraction. The same opcode can occupy different
// slots on different CPUs, and the second-chance table can evict boot code.
export function decodeJitFp(word) {
  if (!word) return null;
  if (!Number.isSafeInteger(word) || word < 0) throw Error('Invalid jitFp entry');
  const signature = Math.floor(word / 2**31) * 1024;
  return {signature:'0x'+signature.toString(16).padStart(8,'0'), count:word % 2**31};
}

export function v27Stats(stats) {
  const cpus = stats?.kwemuCpus ?? [];
  const rows = cpus.filter(Boolean);
  if (!rows.length) return null;
  const hb = 205;
  if (rows.some(r => r.words.length !== 1269 || r.words[hb+170] !== 2701 || r.words[hb+179] !== 2901))
    throw Error('Expected the v29 kw-v27-stats.py layout');
  const sum = i => rows.reduce((n,r) => n+r.words[i],0);
  const objc = i => ({objc_msgSend:sum(hb+i), objc_retain:sum(hb+i+1), objc_release:sum(hb+i+2)});
  return {cpus:rows.length, bFarCalls:sum(hb+172), objcFuseHits:objc(173), objcFuseFallbacks:objc(176),
    dropLoss:sum(397+6), jitFp:sum(hb+164),
    jitFpSlots:cpus.map(r => r ? [...r.words.slice(11+120,11+136),...r.words.slice(hb+144,hb+160)] : null)};
}

export function statsBundle(source) {
  return bundle26(source) + '\n{\nconst aggregate26 = cpuCounters;\n' +
    'cpuCounters = (stats,pairs) => {\nconst cpu = aggregate26(stats,pairs);\n' +
    'if (cpu) cpu.v27stats = (' + v27Stats + ')(stats);\nreturn cpu;\n};\n}\n';
}

// Use consecutive 200 ms observations, so an eviction near the end of a
// window cannot erase earlier hits. Hits evicted between observations are
// unassigned. Never transfer their counts to a new signature.
export function v27Delta(samples) {
  const first = samples[0], last = samples.at(-1);
  if (!first || samples.length < 2 || samples.some(s => !s || s.cpus !== first.cpus)) return null;
  const counts = new Map();
  for (let i=1;i<samples.length;i++) {
    const a = samples[i-1], b = samples[i];
    if (b.jitFp < a.jitFp) return null;
    for (const [cpu,words] of b.jitFpSlots.entries()) {
      if (!words) continue;
      const previous = a.jitFpSlots[cpu];
      if (!previous) return null;
      for (const [slot,word] of words.entries()) {
        if (!word || word === previous[slot]) continue;
        const {signature,count} = decodeJitFp(word);
        const old = decodeJitFp(previous[slot]);
        const hits = old?.signature === signature && old.count <= count ? count-old.count : count;
        counts.set(signature,(counts.get(signature) ?? 0)+hits);
      }
    }
  }
  const difference = key => Object.fromEntries(Object.entries(last[key]).map(([k,v]) => [k,v-first[key][k]]));
  const top = [...counts].sort(([a,n],[b,m]) => m-n || a.localeCompare(b)).slice(0,32)
    .map(([signature,count]) => ({signature,count}));
  const jitFp = last.jitFp-first.jitFp;
  return {cpus:last.cpus, bFarCalls:last.bFarCalls-first.bFarCalls, dropLoss:last.dropLoss-first.dropLoss,
    objcFuseHits:difference('objcFuseHits'), objcFuseFallbacks:difference('objcFuseFallbacks'),
    jitFp, jitFpOpcodes:top, jitFpOutsideTop32:jitFp-top.reduce((n,r) => n+r.count,0)};
}

// kw_prof has a per-CPU sequence and icount, but no wall clock. Bracket
// every batch between the start of the PREVIOUS drain and the end of this
// one. That includes all possible ring publication times, even under load.
// Never attribute a cumulative LABPROFILE snapshot to the gap it arrived in.
export function profileBundle(source, index = {}) {
  function replace(anchor, replacement) {
    if (source.split(anchor).length !== 2) throw Error('Review kw_prof hook ' + anchor);
    source = source.replace(anchor, () => replacement);
  }
  const start = 'if (!k || this.tEnd) return;';
  replace(start, start + `
    const started = this.gapDrainStart;
    this.gapDrainStart = performance.timeOrigin + performance.now();
    this.gapRows = [];`);
  const stop = 'else dv.setUint32(r + R_TAIL, tail, true);\n    }';
  replace(stop, stop + `
    if (started && this.gapRows.length)
      console.log("LABGAP " + JSON.stringify({started,at:performance.timeOrigin+performance.now(),rows:this.gapRows}));`);
  const pc = 'const pc = dv.getBigUint64(s + S_PC, true);';
  replace(pc, pc + `
    const gapCpu = dv.getUint16(s + S_CPU, true);
    if (kind === KIND_KERNEL || kind === KIND_IDLE)
      this.gapRows.push({cpu:gapCpu,process:kind===KIND_IDLE?"idle":comm,
        tier:kind===KIND_IDLE?"idle":"kernel",pc:"0x"+pc.toString(16)});`);
  const where = 'const where = proc ===';
  replace(where, `this.gapRows.push({cpu:gapCpu,process:comm,tier:user?TIERS[tier]:"instruction",
      pc:"0x"+pc.toString(16),blockPc:"0x"+at.toString(16),component:gapComponent(gapIndex,path,off)});
    ` + where);
  return source + '\nconst gapComponent = ' + component + ';\nconst gapIndex = ' + JSON.stringify(index) + ';\n';
}

// Classify actual pointer reversals by distance from this press. A missed
// corner cannot flip the phase of every subsequent turn. Do not mix in
// Clock/CC gestures or restart the phase halfway through Settings.
export function gesturePhase(points, startMs, endMs) {
  const gestures = [];
  let active;
  for (const point of points) {
    if (point[1] === 0) active = [point];
    else if (active && point[1] === 1) active.push(point);
    else if (active) {
      gestures.push({points:active, end:point[0]});
      active = null;
    }
  }
  if (active) gestures.push({points:active, end:Infinity});
  const turns = [], origins = [];
  for (const {points:stroke,end} of gestures) {
    if (stroke[0][0] >= endMs || end <= startMs) continue;
    const corners = pointerTurns(stroke);
    turns.push(...corners);
    const [, ,x,y] = stroke[0];
    const distances = new Map(stroke.map(([at,,u,v]) => [at,Math.hypot(u-x,v-y)]));
    const half = Math.max(...distances.values())/2;
    origins.push(...corners.filter(at => distances.get(at)<half));
  }
  return {turns, origins};
}

function guestSummary(batches) {
  const rows = new Map(), processes = new Map(), components = new Map(), cpus = new Map();
  let samples = 0;
  const add = (map,k) => map.set(k,(map.get(k) ?? 0)+1);
  const sorted = map => Object.fromEntries([...map].sort((a,b) => b[1]-a[1]));
  for (const batch of batches) for (const row of batch.rows) {
    const key = JSON.stringify(row);
    if (!rows.has(key)) rows.set(key,{...row,count:0});
    rows.get(key).count++;
    add(processes,row.process);
    add(cpus,row.cpu);
    if (row.component) add(components,row.component);
    samples++;
  }
  return {samples, processes:sorted(processes), components:sorted(components), cpus:sorted(cpus),
    topPCs:[...rows.values()].sort((a,b) => b.count-a.count).slice(0,32)};
}

// CDP times are monotonic microseconds, including the first timeDelta.
// NavigationStart is in seconds on the same clock, not a Unix timestamp.
export function cdpSamples(profile, navigationStart) {
  assert.ok(Number.isFinite(navigationStart) && profile.samples && profile.samples.length === profile.timeDeltas?.length,
    'Missing CDP sample clock');
  let us = profile.startTime;
  return profile.samples.map((id,i) => {
    us += profile.timeDeltas[i];
    return {id, atMs:us/1000-navigationStart*1000};
  });
}

function workerSummary(workers,startMs,endMs) {
  const result = [];
  for (const {worker,samples,nodes} of workers) {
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

export function stallGaps(window, {events=[], pointerSamples=[], timeOrigin=0, profile=[], workers=[]} = {}) {
  const {turns,origins} = gesturePhase(pointerSamples,window.startMs,window.endMs);
  const gaps = [];
  let startMs = window.startMs;
  for (const endMs of [...window.rawSwapsMs,window.endMs]) {
    const durationMs = endMs-startMs;
    if (durationMs >= 150) {
      const offset = times => times.reduce((best,t) =>
        best === null || Math.abs(startMs-t)<Math.abs(best) ? startMs-t : best,null);
      const gap = {startMs,endMs,durationMs,msFromOrigin:offset(origins),msFromReversal:offset(turns),
        inputWrites:0,guestSubmits:0,stagedImages:0,unstagedPresents:0,hardwarePresents:0,jitRequests:0,jitInstalls:0};
      // Same half-open page clock as the FPS windows. Count successful
      // installed regions, including multi-module replies and stale rejects.
      for (const e of events) {
        if (e.atMs < startMs || e.atMs >= endMs) continue;
        switch (e.kind) {
          case 'input.write': gap.inputWrites++; break;
          case 'guest.submit': gap.guestSubmits++; break;
          case 'scanout.stage': gap.stagedImages++; break;
          case 'scanout.unstaged': gap.unstagedPresents++; break;
          case 'scanout.hardware': gap.hardwarePresents++; break;
          case 'jit.request': gap.jitRequests++; break;
          case 'jit.install': gap.jitInstalls += e.installed; break;
        }
      }
      if (profile.length) gap.guest = guestSummary(profile.filter(b =>
        b.started >= timeOrigin+startMs && b.at < timeOrigin+endMs));
      if (workers.length) gap.workers = workerSummary(workers,startMs,endMs);
      gaps.push(gap);
    }
    startMs = endMs;
  }
  return gaps;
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

function observePage({frameTrace,gestureMatrix,enforceFullVm}) {
  if (frameTrace) window.LAB_FRAME_TRACE = '1';
  if (enforceFullVm) window.LAB_ENFORCE_FULL_VM = '1';
  window.__framesMs = [];
  window.__pointerSamples = [];
  if (frameTrace || gestureMatrix) ['pointerdown','pointermove','pointerup','pointercancel'].forEach((kind,phase) => {
    addEventListener(kind,e => {
      if (e.target.id === 'screen' && (phase !== 1 || e.buttons))
        window.__pointerSamples.push([performance.now(),phase,e.clientX,e.clientY,
          (performance.timeOrigin+e.timeStamp)-performance.timeOrigin]);
    },{capture:true,passive:true});
  });
  addEventListener('DOMContentLoaded',() => {
    new MutationObserver(changes => {
      for (const {target} of changes) if (target.id === 'screen' && target.dataset.frames)
        window.__framesMs.push(performance.now());
    }).observe(document.querySelector('#screen').parentNode,
      {subtree:true,attributes:true,attributeFilter:['data-frames']});
  });
}

export function diagnostics(page,options,captures) {
  const cpu = [], metrics = [], profile = [], workers = [];
  let trace, collecting = false;
  page.on('pageerror',e => console.error('[pageerror]',e.message));
  page.on('console',message => {
    const text = message.text();
    if (text.startsWith('LABCPU ')) cpu.push(JSON.parse(text.slice(7)));
    else if (text.startsWith('LABMETRICS ')) metrics.push({at:Date.now(),data:JSON.parse(text.slice(11))});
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
    const {timeOrigin,frames,pointerSamples} = await page.evaluate(() => ({
      timeOrigin:performance.timeOrigin,frames:window.__framesMs,pointerSamples:window.__pointerSamples}));
    result.timeOrigin = timeOrigin;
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
      if (stallWindows.includes(name)) {
        if (options.stallProfile)
          win.stallProfile = stallGaps(win,{events:trace.events,pointerSamples,timeOrigin,profile,workers});
        if (statsEngine) {
          assert.ok(win.v26stats && win.v27stats,'Missing stable diagnostic samples for '+name);
          console.log('[jitFp]',name,JSON.stringify(win.v27stats.jitFpOpcodes));
        }
      }
      return win;
    }
    for (const [name,window] of Object.entries(windows)) result[name] = window ? summarize(window,name) : null;
    if (result.gestureMatrix) result.gestureMatrix = result.gestureMatrix.map(w => summarize(w));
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
      writeFileSync(resolve(captures,name),rows.map(r => JSON.stringify(r)).join('\n')+'\n');
      return name;
    };
    if (cpu.length) result.cpuSamples = save('cpu.jsonl',cpu);
    if (guestProfile) {
      assert.ok(profile.length,'No kw_prof drains received from the lab worker');
      result.guestProfile = save('profile.jsonl',profile);
    }
  }
  return {workers,drain,finish,latest:() => metrics.at(-1)?.data,
    latestCpu:() => cpu.at(-1)?.cpu, collect:on => { collecting = on; }};
}

// The pinned server knows v27stats. Use its validation and build flags for
// v29stats, selecting only the requested kernel and its matching emitter.
async function originFor(pkgDir,options) {
  if (pkgDir || process.env.LAB_ENGINE !== 'v29stats') return startOrigin(pkgDir,options);
  const stable = options.warmOpfs || options.instantBoot;
  if (stable) process.env[options.warmOpfs ? 'LAB_OPFS_JIT' : 'LAB_OPFS_CKPT'] ??= '1';
  let lab;
  process.env.LAB_ENGINE = 'v27stats';
  try { lab = await import('./server.mjs'); } finally { process.env.LAB_ENGINE = 'v29stats'; }
  lab.paths['unkernel-system'] = 'engine-v29stats.wasm';
  if (process.env.LAB_OFFVCPU_EMIT === '1') lab.paths['jit-emitter'] = 'jit-emitter-v29stats.wasm';
  const site = options.frameTrace
    ? await (await import('./relay/host.mjs')).tracedLabSite((await lab.bundle()).assets)
    : await lab.serve();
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

async function boot(page,origin,pkgDir,first,options,captures,latest) {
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
  let nextWake = 0, nextSwipe = 0, firstGlass, swipedAt, vm;
  while (Date.now()-start < Number(process.env.BOOT_MS || 360000)) {
    await page.waitForTimeout(600);
    const t = (Date.now()-start)/1000;
    const ds = await page.evaluate(() => ({...document.querySelector('#screen').dataset}));
    assert.notEqual(await page.innerText('#status'),'Run failed',ds.error || 'Run failed');
    if (ds.gpuError) assert.fail(ds.gpuError);
    vm = ds.vm ? JSON.parse(ds.vm) : latest()?.vm ?? vm;
    if (vm) checkGuestVm(vm,options.enforceFullVm);
    if (vm && resumed) assert.equal(vm.restored,true,'Instant Boot fell back to cold boot');
    if (ds.power === 'off' && t>=nextWake) {
      await page.click('[data-key="48"]');
      nextWake = t+12;
    }
    if (!ds.frames) continue;
    assert.equal(ds.backend?.toLowerCase(),'webgpu','Expected OffscreenCanvas WebGPU');
    if (ds.liveGlass) firstGlass ??= t;
    if (!ds.liveGlass && !(resumed && vm?.restored && ds.checkpoint === 'running')) continue;
    const grid = await gridState(page);
    if ((grid.icons && grid.wallpaper) || await stockScreen(page,'home')) {
      checkGuestVm(vm,options.enforceFullVm);
      await page.locator('#screen').screenshot({path:resolve(captures,'home-offscreen.png')});
      return {...session,vm,homeSec:round(t),firstGlassSec:firstGlass==null ? null : round(firstGlass),swipedAt};
    }
    if (t>=nextSwipe && ds.power !== 'off' && (grid.locked || await stockScreen(page,'lock') || t-firstGlass>45)) {
      swipedAt = await page.evaluate(() => {
        const now = performance.now();
        document.querySelector('#swipe').click();
        return now;
      });
      nextSwipe = t+30;
      await page.waitForTimeout(1600);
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
    const startMs = await stamp(page);
    await wait(duration);
    return {startMs,endMs:await stamp(page),face};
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
  diag.collect(true);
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
  diag.collect(false);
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
  return windows;
}

async function measure({chromium,options,pkgDir,profile,captures,first}) {
  const engine = process.env.LAB_ENGINE;
  const statsEngine = ['v27stats','v29stats'].includes(engine);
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
    if (!pkgDir && (statsEngine || engine==='v26stats' || guestProfile)) {
      const stages = guestProfile && existsSync('tmp/ios-stages.json') ? JSON.parse(readFileSync('tmp/ios-stages.json','utf8')) : {};
      await context.route(origin.url+'{worker,diagnostic}.js',async route => {
        const response = await route.fetch();
        let body = await response.text();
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
    const session = await boot(page,origin,pkgDir,first,options,captures,diag.latest);
    const {vm} = session;
    const restart = first ? verifyRestart(first,session,vm,options) : null;
    await page.waitForTimeout(3500);
    if (!first && options.instantBoot) return {...session,...await saveCheckpoint(page)};
    await diag.drain();
    const result = {...session,...restart,options,offscreenDirectGpu:true,cpus:vm.cpus,ramMiB:vm.ramMiB,
      mode:!first ? 'cold' : options.instantBoot ? 'instant-boot' : 'warm-opfs',
      package:pkgDir || 'lab-server',engine:engine || 'stock',
      versionBadge:await page.locator('#appVersion').innerText().catch(() => '')};
    if (cdp) {
      const browser = context.browser();
      const host = options.stallProfile ? await samplingBrowser(browser,context,page,diag.workers) : browser;
      result.cdpProfile = [];
      sampler = await workerSampler(host,origin.url,vm.cpus,rec => result.cdpProfile.push(rec));
    }
    const primer = options.warmOpfs && !first;
    const windows = await gestures(page,result,options,captures,diag,sampler,primer);
    await diag.finish(result,windows,statsEngine,guestProfile);
    const finalVm = await page.locator('#screen').getAttribute('data-vm');
    if (finalVm) assert.deepEqual(JSON.parse(finalVm),vm,'VM changed during the benchmark');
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
    for (const field of ['memoryType','tableType']) if (vm[field]) assert.equal(vm[field],result[field]);
    writeFileSync(resolve(captures,'fps-results.json'),JSON.stringify(result,null,2));
    console.log('[bench]',result.mode,{captures,vm,valid:result.valid,iosCadenceNote});
    if (!primer) assert.ok(result.valid,'Invalid FPS windows '+[...result.missingWindows,...result.invalidStrokes].join(', '));
    return session;
  } finally {
    await sampler?.close().catch(() => {});
    try { await context?.close(); } finally { await origin.close(); }
  }
}

async function main() {
  process.chdir(fileURLToPath(new URL('.',import.meta.url)));
  const env = process.env, options = benchOptions(process.argv.slice(2),env);
  if (['v26stats','v27stats','v29stats'].includes(env.LAB_ENGINE)) {
    env.LAB_TELEMETRY ??= '1';
    env.LAB_JIT_BUDGET ??= '262144';
  }
  if (options.stallProfile && env.LAB_ACTIVITY==='1') {
    env.LAB_TIMELINE ??= '1';
    env.LAB_TELEMETRY ??= '1';
  }
  const {chromium} = await import('playwright-core');
  const captures = resolve(env.LAB_CAPTURES || 'tmp/v29-fps');
  const pkgDir = env.LAB_PACKAGE ? resolve(env.LAB_PACKAGE) : null;
  await experiment(options,captures,args => measure({...args,chromium,options,pkgDir}));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
