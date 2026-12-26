// SPDX-License-Identifier: AGPL-3.0-only
// One fresh profile per experiment. Reuse it only across the two launches
// of --warm-opfs or --instant-boot. The optional matrix follows the v26 run.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {stockScreen, dragScreen} from '../app/metal-home-check.mjs';
import {gridState} from './grid-check.mjs';
import {workerSampler} from './host-profile.mjs';
import {checkGuestVm} from './host-scaling.mjs';
import {benchOptions as options26, summarizeWindow as window26, homeScreen} from './bench-fps-v26.mjs';
export {homeScreen, todayView} from './bench-fps-v26.mjs';

export function benchOptions(args = [], env = {}) {
  for (const arg of args) {
    if (!['--warm-opfs','--instant-boot','--gesture-matrix','--frame-trace','--probe-home-x'].includes(arg)
        && !/^--intra-period-ms=[^=]+$/.test(arg)) throw Error('Unknown benchmark option ' + arg);
  }
  const warmOpfs = args.includes('--warm-opfs') || env.LAB_WARM_OPFS === '1';
  const instantBoot = args.includes('--instant-boot') || env.LAB_INSTANT_BOOT === '1';
  if (warmOpfs && instantBoot) throw Error('Run --warm-opfs and --instant-boot separately');
  return {...options26(args, env), warmOpfs, instantBoot,
    gestureMatrix: args.includes('--gesture-matrix') || env.LAB_GESTURE_MATRIX === '1'};
}

const round = n => +n.toFixed(2);
export function gestureMatrix() {
  const cases = [];
  for (const axis of ['settings','home']) {
    const [from, distance] = axis === 'home' ? [0.86, 0.61] : [0.66, 0.34];
    for (const reversalPeriodMs of [1200, 1800, 2600]) {
      // Vary one spatial parameter at a time. Two reversals per triangle.
      for (const [variant, start, travel] of [['base',from,distance], ['short',from,distance/2], ['shift',from-0.1,distance]]) {
        cases.push({axis, variant, from: start, travel, reversalPeriodMs, periodMs: 2 * reversalPeriodMs});
      }
    }
  }
  return cases;
}

// Measure actual pointer turns on the page clock. A delayed or skipped
// mouse.move must not make a nominal, unsent corner look like a reversal.
export function pointerTurns(samples) {
  const turns = [];
  let previous, direction = 0;
  for (const [atMs, phase, x, y] of samples) {
    if (phase !== 1) {
      previous = phase === 0 ? {atMs, x, y} : undefined;
      direction = 0;
      continue;
    }
    if (!previous) continue;
    const dx = x - previous.x, dy = y - previous.y;
    const next = Math.sign(Math.abs(dx) >= Math.abs(dy) ? dx : dy);
    if (!next) continue;
    if (direction && direction !== next) turns.push(previous.atMs);
    direction = next;
    previous = {atMs, x, y};
  }
  return turns;
}

// Align the corners actually delivered over vsock with browser corners.
// Match only unambiguous original event stamps. Pointer coordinates stay
// local to this calculation and are never written to the trace.
export function deliveredTurns(samples, events) {
  const byTime = new Map(), pending = new Map(), points = [];
  for (const sample of samples) {
    const stamp = sample[4];
    if (stamp > 0) byTime.set(stamp,byTime.has(stamp) ? null : sample);
  }
  for (const {kind,atMs,inputSeq,phase,sourceMs} of events) {
    if (!inputSeq) continue;
    if (kind === 'input.receive') {
      const sample = byTime.get(sourceMs);
      if (sample && sample[1] === phase) pending.set(inputSeq,sample);
    } else if (kind === 'input.guest') {
      const sample = pending.get(inputSeq);
      if (sample) points.push([atMs,phase,sample[2],sample[3]]);
      else if (phase !== 1) points.push([atMs,3]); // never join separate gestures
    }
  }
  return pending.size ? pointerTurns(points) : null;
}

function distribution(values) {
  values.sort((a,b) => a-b);
  const p = q => values.length ? round(values[Math.min(values.length-1, Math.floor(q*values.length))]) : null;
  return {samples:values.length, p50Ms:p(.5), p95Ms:p(.95), p99Ms:p(.99), maxMs:p(1)};
}

// A temporal proxy. IDTC has no SpringBoard consumption acknowledgement.
// Count the newest completed input at the first subsequent guest submit
// and first successful hardware present. No repeated samples for idle swaps.
export function inputLatency(events, startMs, endMs) {
  const pending = new Map(), toSubmit = [], toPresent = [], submitToPresent = [];
  const toReceive = [], toDispatch = [], toGuest = [];
  let received = 0, coalesced = 0, delivered = 0, missingSource = 0;
  for (const {kind, atMs, sourceMs, inputSeq} of events) {
    if (atMs < startMs || atMs >= endMs || !inputSeq) continue;
    if (kind === 'input.receive') {
      received++;
      const stamped = sourceMs > 0 && sourceMs <= atMs;
      if (!stamped) missingSource++;
      else toReceive.push(atMs - sourceMs);
      pending.set(inputSeq, {start:stamped ? sourceMs : atMs, receive:atMs});
      continue;
    }
    const p = pending.get(inputSeq);
    if (!p) continue;
    if (kind === 'input.coalesce') {
      coalesced++;
      pending.delete(inputSeq);
    } else if (kind === 'input.dispatch') {
      toDispatch.push(atMs - p.receive);
      p.dispatch = atMs;
    } else if (kind === 'input.guest') {
      if (p.dispatch !== undefined) toGuest.push(atMs - p.dispatch);
      delivered++;
      p.sent = true;
    } else if (kind === 'guest.submit' && p.sent && p.submit === undefined) {
      p.submit = atMs;
      toSubmit.push(atMs - p.start);
    } else if (kind === 'scanout.hardware' && p.submit !== undefined) {
      toPresent.push(atMs - p.start);
      submitToPresent.push(atMs - p.submit);
      pending.delete(inputSeq);
    }
  }
  return {method:'latest vsock write → next guest submit → next hardware present (temporal proxy)',
    received, coalesced, delivered, missingSource, inputToReceive:distribution(toReceive),
    receiveToDispatch:distribution(toDispatch), dispatchToGuest:distribution(toGuest), inputToSubmit:distribution(toSubmit),
    submitToPresent:distribution(submitToPresent), inputToPresent:distribution(toPresent)};
}

export function summarizeWindow(frames, startMs, endMs, turns = [], events, guestTurns = null) {
  const result = window26(frames, startMs, endMs);
  result.zeroFrameSeconds = result.perSecond.slice(0, Math.floor((endMs-startMs)/1000)).filter(n => n === 0).length;
  result.reversalsMs = turns.filter(t => t >= startMs && t < endMs);
  const gaps = [];
  let last = startMs, nearGuest = 0;
  for (const t of [...result.rawSwapsMs, endMs]) {
    if (t - last >= 50) {
      // Count a gap once even if it straddles several turns. Include edge
      // stalls and signed timing relative to each observed corner.
      const near = turns.filter(r => last - 100 <= r && r <= t + 100);
      if (guestTurns?.some(r => last - 100 <= r && r <= t + 100)) nearGuest++;
      gaps.push({startMs:last, durationMs:round(t-last), reversalOffsetsMs:near.map(r => round(last-r))});
    }
    last = t;
  }
  result.gapsNearReversal = gaps.filter(g => g.reversalOffsetsMs.length).length;
  result.gaps = gaps;
  if (events) result.latency = inputLatency(events, startMs, endMs);
  if (guestTurns) {
    result.guestReversalsMs = guestTurns.filter(t => t >= startMs && t < endMs);
    result.gapsNearGuestReversal = nearGuest;
  }
  return result;
}

// Downsampled RGB. Ignore status bar and dock. Require broad, reversible
// displacement so a clock tick or a blinking widget cannot validate a drag.
export function strokeMovement(before, mid, after, width = 96) {
  const frames = [before, mid, after];
  const height = before.length / (3*width);
  assert.ok(Number.isInteger(height) && height > 0 && frames.every(f => f.length === before.length), 'Invalid stroke pixels');
  const hashes = frames.map(f => createHash('sha256').update(f).digest('hex'));
  function change(other) {
    let count = 0;
    const bands = new Set();
    for (let i=0; i<mid.length; i+=3) {
      if (Math.max(...[0,1,2].map(c => Math.abs(mid[i+c]-other[i+c]))) < 24) continue;
      count++;
      bands.add(Math.floor(i*6/mid.length));
    }
    return {pct:round(count*300/mid.length), bands:bands.size};
  }
  const outward = change(before), returning = change(after);
  // Match a left-moving patch against the same crop at rest, using
  // identical overlap for the shifted and unshifted error at each offset.
  let best = 0, shift = 0;
  for (let dx=2; dx<=width*.72; dx++) {
    let still = 0, moved = 0;
    for (let y=0; y<height; y+=2) for (let x=0; x<width-dx; x++) {
      const i = 3*(y*width+x);
      for (let c=i; c<i+3; c++) {
        still += Math.abs(mid[c]-before[c]);
        moved += Math.abs(mid[c]-before[c+dx*3]);
      }
    }
    const gain = still ? 1 - moved/still : 0;
    if (gain > best) { best = gain; shift = dx; }
  }
  return {pageMoved: [outward,returning].every(c => c.pct >= 4 && c.bands >= 3) && best >= .15,
    identicalStrokeFrames: new Set(hashes).size === 1,
    strokeHashes:{before:hashes[0], mid:hashes[1], after:hashes[2]},
    strokeDiff:{outward, returning, shiftPx:shift, matchGain:round(best), width, height}};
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

// Read limits on the *loaded* kernel, including imports. Pointer width,
// device RAM, browser support, and the emitter's own memory are independent.
export function wasmTypes(bytes) {
  let pos = 0, memoryType, tableType;
  function byte() {
    if (pos >= bytes.length) throw Error('Truncated Wasm');
    return bytes[pos++];
  }
  function leb() {
    let n=0, factor=1;
    for (let i=0; i<10; i++) {
      const b=byte();
      n += (b & 127)*factor;
      if (!(b & 128)) return n;
      factor *= 128;
    }
    throw Error('Invalid Wasm LEB');
  }
  function name() { const n=leb(); pos+=n; }
  function type() { const b=byte(); if (b===0x63 || b===0x64) leb(); }
  function limits(table) {
    if (table) type();
    const flags=leb();
    if (table) tableType ??= flags&4 ? 'table64' : 'table32';
    else memoryType ??= flags&4 ? 'memory64' : 'memory32';
    leb();
    if (flags&1) leb();
  }
  for (const expected of [0,97,115,109,1,0,0,0]) assert.equal(byte(),expected,'Invalid Wasm header');
  while (pos < bytes.length && !(memoryType && tableType)) {
    const section = byte(), len = leb(), end = pos+len;
    assert.ok(end <= bytes.length, 'Truncated Wasm section');
    if (section === 2) {
      for (let n=leb(); n>0; n--) {
        name(); name();
        switch (byte()) {
          case 0: leb(); break;
          case 1: limits(true); break;
          case 2: limits(false); break;
          case 3: type(); byte(); break;
          case 4: byte(); leb(); break;
          default: throw Error('Unknown Wasm import kind');
        }
      }
    } else if ((section === 4 || section === 5) && leb()) limits(section === 4);
    assert.ok(pos<=end, 'Invalid Wasm section length');
    pos=end;
  }
  assert.ok(memoryType && tableType, 'Missing kernel Wasm memory/table');
  return {memoryType, tableType};
}

// Runs in the diagnostic bundle only, before kw-counters.mjs discards the
// reserved words. No register values, instruction words or guest pointers.
export function v26Stats(stats) {
  const rows = stats?.kwemuCpus?.filter(Boolean) ?? [];
  if (!rows.length) return null;
  const hb = 205, ax = 397, ar = 11 + 150;
  if (rows.some(r => r.words.length !== 1269 || r.words[hb+170] !== 2701))
    throw Error('Expected the kw-v27-stats.py layout in engine-v26stats.wasm');
  const sum = i => rows.reduce((n,r) => n+r.words[i],0);
  const retired = rows.reduce((n,r) => n+r.icount,0);
  // Same PC and same backing page, split into discarded ops and changed
  // contents. PC remaps and other-PC victim replacements are separate.
  const redecodes = sum(ar+6) + sum(ar+7);
  return {retired, cpus:rows.length, remainingHeatLog2:Array.from({length:20},(_,i) => sum(111+i)),
    neverCompilableInsns:sum(ax), neverPasses:sum(hb+171), countdownInsns:sum(ax+1),
    handbackInsns:sum(ax+2)+sum(ax+3), handbacks:sum(204), stubs:sum(hb+163),
    jitFp:sum(hb+164), tlbHandbacks:sum(hb+165), bl:sum(hb+166), smallLeafCalls:sum(hb+167),
    indirectBranches:sum(hb+168), returns:sum(hb+169), nurseryResets:sum(ar),
    redecodes, redecodesPerMillionInsns:retired ? 1e6*redecodes/retired : null,
    discardedOps:sum(ar+6), changedCode:sum(ar+7), remapped:sum(ar+8), conflictEvictions:sum(ar+9)};
}

export function statsDelta(a, b) {
  if (!a || !b || a.cpus !== b.cpus || b.retired < a.retired) return null;
  const delta = {cpus:b.cpus};
  for (const key of Object.keys(b)) {
    if (key === 'cpus' || key === 'redecodesPerMillionInsns') continue;
    delta[key] = Array.isArray(b[key]) ? b[key].map((n,i) => n-a[key][i]) : b[key]-a[key];
  }
  delta.redecodesPerMillionInsns = delta.retired ? round(1e6*delta.redecodes/delta.retired) : null;
  return delta;
}

// Observe the existing LABCPU timer. All changes are to a memory-only
// Playwright response for LAB_ENGINE=v26stats, never to the package.
export function statsBundle(source) {
  if (!/\bfunction cpuCounters\(/.test(source)) throw Error('Missing LABCPU hook for v26stats');
  return source + '\n{\nconst aggregate = cpuCounters;\ncpuCounters = (stats, pairs) => {\n' +
    'const cpu = aggregate(stats, pairs);\nif (cpu) cpu.v26stats = (' + v26Stats + ')(stats);\nreturn cpu;\n};\n}\n';
}

// This function is serialized into the page. Only inspect the JIT cache,
// never the disk overlay, checkpoints, file contents or names outside it.
export async function jitCache(storage = navigator.storage) {
  const directory = 'tabphone-v10-jit-cache';
  const info = {directory, bytes:0, payloadBytes:0, files:0};
  try {
    const dir = await (await storage.getDirectory()).getDirectoryHandle(directory);
    for await (const file of dir.values()) {
      if (file.kind !== 'file') continue;
      const {size} = await file.getFile();
      info.files++;
      info.bytes += size;
      if (file.name.endsWith('.bin')) info.payloadBytes += size;
    }
  } catch (e) {
    if (e.name !== 'NotFoundError') return {...info, error:e.name || String(e)};
  }
  return info;
}

export function opfsMetrics(metrics) {
  const j = metrics?.jit, opfs = metrics?.opfs ?? j?.opfs;
  // v26 prewarmed includes sibling broadcasts and duplicates on different
  // CPUs. It is not a unique demand-hit count, even with one compiler.
  const uniqueHits = j?.opfsUniqueHits ?? j?.uniqueOpfsHits ?? j?.opfsHitsUnique ?? opfs?.uniqueHits ?? null;
  const deliveries = j?.opfsDeliveries ?? j?.opfsPrewarmDeliveries ?? opfs?.deliveries ?? null;
  return {uniqueHits, deliveries, prewarmed:j?.prewarmed ?? null,
    bytesWritten:j?.opfsBytesWritten ?? opfs?.bytesWritten ?? null};
}

function counters(metrics) {
  const out = {};
  for (const group of ['jit','gpu','metal','direct','opfs','io','shaders','pipelines','manifest','overlay','input','v27']) {
    const values = metrics?.[group] ?? (group === 'opfs' ? metrics?.jit?.opfs : undefined);
    const fields = Object.entries(values ?? {}).filter(([,v]) => Number.isFinite(v));
    if (fields.length) out[group] = Object.fromEntries(fields);
  }
  return out;
}

export function counterDelta(a,b) {
  const before = counters(a), after = counters(b);
  const out = {};
  for (const [group,fields] of Object.entries(after)) {
    out[group] = Object.fromEntries(Object.entries(fields).filter(([k]) => Number.isFinite(before[group]?.[k]))
      .map(([k,v]) => [k, v - before[group][k]]));
  }
  return out;
}

const stableOrigin = 'http://127.0.0.1:41926';
async function labOrigin() {
  const {bundle, serve} = await import('./server.mjs');
  const site = process.env.LAB_FRAME_TRACE === '1'
    ? await (await import('./relay/host.mjs')).tracedLabSite((await bundle()).assets)
    : await serve();
  const url = new URL(site.url);
  if (process.env.TABPHONE_PORT === '41926') {
    // Rebind the existing isolated lab server before publishing its URL.
    // Keep its random prefix, asset selection and response headers intact.
    const closed = once(site.server,'close');
    site.server.close();
    await closed;
    site.server.listen(41926,'127.0.0.1');
    await once(site.server,'listening');
    url.port = '41926';
  }
  console.log(url.href);
  process.once('SIGTERM', () => { site.server.close(); site.server.closeAllConnections(); });
}

export async function startOrigin(pkgDir, options) {
  const stable = options.warmOpfs || options.instantBoot;
  const argv = pkgDir ? [resolve(pkgDir,'start.cjs')] : [fileURLToPath(import.meta.url),'--lab-origin'];
  const env = {...process.env, LAB_FRAME_TRACE:options.frameTrace?'1':'0', ...(stable?{TABPHONE_PORT:'41926'}:{})};
  if (!pkgDir && stable) {
    const feature = options.warmOpfs ? 'LAB_OPFS_JIT' : 'LAB_OPFS_CKPT';
    env[feature] ??= '1';
    assert.equal(env[feature], '1', 'Restart mode requires '+feature+'=1');
    env.LAB_TELEMETRY ??= '1';
  }
  const child = spawn(process.execPath,argv,{stdio:['ignore','pipe','inherit'],env});
  const exited = once(child, 'close');
  async function close() {
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    try { await exited; } finally { clearTimeout(timer); }
  }
  const startup = setTimeout(() => child.kill('SIGKILL'), 120000);
  try {
    for await (const line of createInterface({input:child.stdout})) {
      if (!line.startsWith('http://127.0.0.1:')) continue;
      const url = new URL(line.trim());
      if (stable) assert.equal(url.origin, stableOrigin, 'Port 41926 is busy. Refusing an OPFS origin fallback');
      return {url:url.href, close};
    }
    throw Error('Launcher did not print a local URL');
  } catch (err) {
    await close();
    throw err;
  } finally { clearTimeout(startup); }
}

export function verifyRestart(first, second, vm, options) {
  assert.equal(first.origin,stableOrigin,'Cold launcher did not use 41926');
  assert.equal(second.origin,first.origin,'Origin changed on restart');
  assert.equal(second.profileId,first.profileId,'Browser profile did not survive restart');
  assert.equal(second.browserVersion,first.browserVersion,'Browser version changed on restart');
  if (first.vm) {
    assert.equal(vm.cpus,first.vm.cpus,'CPU count changed on restart');
    assert.equal(vm.ramMiB,first.vm.ramMiB,'RAM changed on restart');
  }
  assert.equal(vm.restored,options.instantBoot,'Unexpected cold boot / checkpoint mode');
  if (options.instantBoot) assert.equal(first.checkpointPersisted,true,'Missing persisted checkpoint');
  if (options.warmOpfs) assert.ok(second.cache.payloadBytes > 0 && !second.cache.error, 'No persisted OPFS JIT cache payload');
  return {originStableAcrossRestart:true, profilePreserved:true, coldOrigin:first.origin,
    coldHomeSec:first.homeSec, warmCacheAtStart:second.cache, zeroClick:options.instantBoot,
    checkpointPersisted:!!first.checkpointPersisted, checkpointSaveMs:first.saveMs ?? null};
}

export function suiteChecks(result) {
  const home = ['homeIntraPan5s','homePage1Drag8s','homeTodayDrag8s'];
  // Unlock isn't expected when restoring a checkpoint saved at Home.
  const required = ['stopwatchDigital','stopwatchAnalog60Hz','controlCenterDrag5s',
    'settingsScrollCold5s','settingsScrollWarm5s',...home];
  const missingWindows = required.filter(k => !result[k]);
  const invalidStrokes = home.filter(k => result[k] && !result[k].pageMoved);
  return {missingWindows, invalidStrokes, valid:!missingWindows.length && !invalidStrokes.length};
}

export function diffMetrics(a, b) {
  if (!a || !b) return null;
  const dg = (k) => +(((b.gpu?.[k] || 0) - (a.gpu?.[k] || 0))).toFixed(1);
  const dgi = (k) => ((b.gpu?.[k] || 0) - (a.gpu?.[k] || 0));
  const dj = (k) => ((b.jit?.[k] || 0) - (a.jit?.[k] || 0));
  const dd = (k) => ((b.direct?.[k] || 0) - (a.direct?.[k] || 0));
  const subs = dgi('submissions');
  const pipe = dgi('pipelinedSubmissions');
  const fused = dgi('fusedPresents');
  const bgHits = dgi('bindGroupCacheHits');
  const bgMiss = dgi('bindGroupCacheMisses');
  const selDiff = {};
  for (const k of Object.keys(b.gpu?.selectors || {})) {
    const d = (b.gpu.selectors[k] || 0) - (a.gpu?.selectors?.[k] || 0);
    if (d > 0) selDiff['0x' + Number(k).toString(16)] = d;
  }
  const v27 = counterDelta(a, b);
  return {
    v27,
    ...Object.fromEntries(['tfBeforeInstall','densitySkipped','opfsBytesWritten','leafInlined']
      .map(k => [k, v27.jit?.[k] ?? v27.gpu?.[k] ?? v27.metal?.[k] ?? v27.v27?.[k] ??
        (k === 'opfsBytesWritten' ? v27.opfs?.bytesWritten : undefined) ?? null])),
    frames: (b.frames || 0) - (a.frames || 0),
    submissions: subs,
    pipelined: pipe,
    syncSubs: subs - pipe,
    fusedPresents: fused,
    piggybackBatches: dgi('piggybackBatches'),
    selectors: selDiff,
    lifecycle: Object.fromEntries(Object.keys(b.gpu?.lifecycle || {}).map(k => [k, (b.gpu.lifecycle[k] || 0) - (a.gpu?.lifecycle?.[k] || 0)]).filter(([, v]) => v > 0)),
    encodeMs: dg('encodeMs'),
    uploadMs: dg('uploadMs'),
    waitMs: dg('waitMs'),
    writebackMs: dg('writebackMs'),
    commandMs: dg('commandMs'),
    shadowSkippedMiB: +(dgi('shadowSkippedBytes') / 1048576).toFixed(2),
    shadowDirtyMiB: +(dgi('shadowDirtyBytes') / 1048576).toFixed(2),
    linearSyncSkipped: dgi('linearSyncSkipped'),
    bindGroupCacheHits: bgHits,
    bindGroupCacheMisses: bgMiss,
    bindGroupHitPct: (bgHits + bgMiss) > 0 ? +((bgHits * 100) / (bgHits + bgMiss)).toFixed(1) : null,
    jitAttempts: dj('attempts'),
    jitHits: dj('hits'),
    jitAsyncQueued: dj('asyncQueued'),
    jitPrewarmed: dj('prewarmed'),
    jitRemoteHits: dj('remoteHits'),
    jitSuperBatches: dj('superBatches'),
    jitSuperMerged: dj('superMerged'),
    jitCompileMs: +(dj('compileUs') / 1000).toFixed(1),
    livePacksBuilt: dj('livePacksBuilt'),
    livePackRegions: dj('livePackRegions'),
    livePackSwaps: dj('livePackSwaps'),
    livePackSkippedStale: dj('livePackSkippedStale'),
    livePackRepacks: dj('livePackRepacks'),
    turbofanPretiered: dj('turbofanPretiered'),
    turbofanPretierMs: +(dj('turbofanPretierMs')).toFixed(1),
    dedupHits: dj('dedupHits'),
    directZc: dd('zeroCopyHits'),
    directPooled: dd('pooledHits'),
    directZeroHits: dd('zeroDirectHits'),
    directWakesHits: dd('wakesDirectHits'),
    directFallbacks: dd('fallbacks'),
    directEvictions: dd('evictions'),
    directPfnQueries: dd('pfnQueries'),
    directPfnPages: dd('pfnPages'),
    directReadMiB: +(dd('readBytes') / 1048576).toFixed(2),
    simdDiffHits: dd('simdDiffHits'),
    simdDiffCalls: dd('simdDiffCalls'),
    simdDiffReused: dd('simdDiffReused'),
    simdDiffMiB: +(dd('simdDiffBytes') / 1048576).toFixed(2),
    recycledUniforms: dgi('recycledUniforms'),
    recycledFbCopies: dgi('recycledFbCopies'),
    recycledSampleTex: dgi('recycledSampleTex'),
    recycledTextures: dgi('recycledTextures'),
    staleClears: dgi('staleClears'),
    displayFastWakes: dgi('displayFastWakes'),
    displayWaitTimeouts: dgi('displayWaitTimeouts'),
    unstagedPresents: dgi('unstagedPresents'),
    variantCompiles: dgi('variantCompiles'),
    variantCompileMs: dg('variantCompileMs'),
    variantCacheHits: dgi('variantCacheHits'),
    residentOmittedMiB: +(dgi('residentOmittedBytes') / 1048576).toFixed(2),
  };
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

async function measure({chromium, options, pkgDir, captures, profile, first}) {
  const resumed = !!first && options.instantBoot;
  const mode = !first ? 'cold' : resumed ? 'instant-boot' : 'warm-opfs';
  mkdirSync(captures,{recursive:true});
  const cdpRecords = [];
  const origin = await startOrigin(pkgDir, options);
  let context, sampler;
  try {
    const args = (process.env.LAB_CHROMIUM_ARGS || '').trim().split(/\s+/).filter(Boolean);
    context = await chromium.launchPersistentContext(profile, {channel:'chromium', chromiumSandbox:true, timeout:140000,
      viewport:{width:1290, height:908}, args});
    const browser = context.browser();
    const page = context.pages()[0] ?? await context.newPage();
    const files = ['rootfs.img','data.img'].map(f => resolve('../inputs',f));
    if (!pkgDir && process.env.LAB_ENGINE === 'v26stats') {
      await context.route(origin.url+'{worker,diagnostic}.js', async route => {
        const response = await route.fetch();
        await route.fulfill({response,body:statsBundle(await response.text())});
      });
    }
    let kernelPath;
    page.on('response', r => {
      if (r.ok() && ['unkernel-system','unkernel'].some(k => r.url() === origin.url+k))
        kernelPath = r.url().slice(origin.url.length);
    });
    let trace;
    async function collectTrace() {
      if (!options.frameTrace) return;
      // Drain between gestures, never during an FPS window. Otherwise the
      // optional matrix or a busy boot can overwrite earlier windows.
      const chunk = JSON.parse(await page.evaluate(previous => {
        const {timeOrigin,capacity,total,events} = window.__tabphoneFrameTrace();
        return JSON.stringify({timeOrigin,capacity,total,events:events.filter(e => e.seq > previous)});
      }, trace?.total ?? 0));
      if (!trace) trace = {...chunk,events:[]};
      assert.equal(trace.timeOrigin,chunk.timeOrigin,'Trace clock changed');
      assert.ok(chunk.total >= trace.total,'Trace reset');
      trace.total = chunk.total;
      for (const e of chunk.events) trace.events.push(e);
      trace.dropped = trace.total - trace.events.length;
    }
    await page.addInitScript(({frameTrace, gestureMatrix, enforceFullVm}) => {
      if (frameTrace) window.LAB_FRAME_TRACE = '1';
      if (enforceFullVm) window.LAB_ENFORCE_FULL_VM = '1';
      window.__framesMs = [];
      window.__pointerSamples = [];
      if (frameTrace || gestureMatrix) ['pointerdown','pointermove','pointerup','pointercancel'].forEach((kind,phase) => {
        addEventListener(kind, e => {
          if (e.target.id === 'screen' && (phase !== 1 || e.buttons))
            window.__pointerSamples.push([performance.now(),phase,e.clientX,e.clientY,
              frameTrace ? (performance.timeOrigin + e.timeStamp) - performance.timeOrigin : 0]);
        }, {capture:true, passive:true});
      });
      addEventListener('DOMContentLoaded', () => {
        const el = document.querySelector('#screen');
        if (el) {
          // A recovery boot can replace the transferred canvas.
          new MutationObserver(changes => {
            for (const change of changes) if (change.target.id === 'screen' && change.target.dataset.frames)
              window.__framesMs.push(performance.now());
          }).observe(el.parentNode, { subtree: true, attributes: true, attributeFilter: ['data-frames'] });
        }
        // Older packages only publish the actual configuration in the host log.
        const log = document.querySelector('#log');
        if (log) new MutationObserver((_, observer) => {
          if (document.querySelector('#screen')?.dataset.vm) return observer.disconnect();
          const m = /\[Host\] (\d+) vCPUs .*?, (\d+) MiB RAM/.exec(log.textContent);
          if (m) window.__legacyVm = {cpus: +m[1], ramMiB: +m[2]};
        }).observe(log, { childList: true });
      });
    }, options);

    let latestMetrics = null;
    const activityBins = [], cpuBins = [], metricBins = [];
    const rbLogs = [];
    const liftoffWarm = [];
    page.on('pageerror', e => console.error('[pageerror]', e.message));
    page.on('console', m => {
      const txt = m.text();
      if (txt.startsWith('LABMETRICS ')) {
        try {
          latestMetrics = JSON.parse(txt.slice('LABMETRICS '.length));
          metricBins.push({at:Date.now(), metrics:latestMetrics});
        } catch {}
      } else if (txt.startsWith('LABCPU ')) {
        cpuBins.push(JSON.parse(txt.slice('LABCPU '.length)));
      } else if (txt.startsWith('LABACTIVITY ')) {
        try { activityBins.push(JSON.parse(txt.slice('LABACTIVITY '.length))); } catch {}
      } else if (/^(RBTRACE|RBREJECT|RBSAMPLER|RBSAMPLER_ERR|RBRANGE|RBGPUREJ) /.test(txt)) {
        if (rbLogs.length < 4096) rbLogs.push(txt);
        if (txt.startsWith('RBREJECT ') || txt.startsWith('RBSAMPLER') || txt.startsWith('RBRANGE ') || txt.startsWith('RBGPUREJ ')) {
          console.log('[rb]', txt.slice(0, 300));
          const prev = rbLogs.length >= 2 ? rbLogs[rbLogs.length - 2] : '';
          if (txt.startsWith('RBREJECT ') && prev.startsWith('RBTRACE ')) console.log('[rb-prev]', prev.slice(0, 400));
        }
      } else if (txt.includes('off-thread Liftoff prewarm')) {
        liftoffWarm.push(txt);
        console.log(txt);
      } else if (m.type() === 'error') {
        console.error('[console.error]', txt.slice(-400));
      }
    });
    function summarizeActivity(t0Epoch, t1Epoch) {
      const procs = {};
      const loc = {};
      let samples = 0, jitStart = null, jitEnd = null;
      for (const b of activityBins) {
        if (b.at < t0Epoch || b.started > t1Epoch) continue;
        if (b.jit) { jitStart ??= b.jit; jitEnd = b.jit; }
        for (const [proc, tiers] of Object.entries(b.counts || {})) {
          const dst = procs[proc] ??= {};
          for (const [tier, n] of Object.entries(tiers)) {
            dst[tier] = (dst[tier] || 0) + n;
            samples += n;
          }
        }
        if (b.locality) {
          for (const [role, m] of Object.entries(b.locality)) {
            const dst = loc[role] ??= {};
            for (const [k, v] of Object.entries(m)) dst[k] = (dst[k] || 0) + v;
          }
        }
      }
      if (!samples) return null;
      const top = Object.entries(procs)
        .map(([name, tiers]) => {
          const tot = Object.values(tiers).reduce((a, b) => a + b, 0);
          return [name, { pct: +((tot * 100) / samples).toFixed(1), ...tiers }];
        })
        .sort((a, b) => b[1].pct - a[1].pct)
        .slice(0, 8);
      return {
        samples,
        top: Object.fromEntries(top),
        ...(Object.keys(loc).length ? { locality: loc } : {}),
        jitDelta: jitStart && jitEnd ? {
          compiled: jitEnd.compiled - jitStart.compiled,
          freed: jitEnd.freed - jitStart.freed,
          compileMs: jitEnd.compileMs - jitStart.compileMs,
          gcNudges: jitEnd.gcNudges - jitStart.gcNudges,
        } : null,
      };
    }

    await page.goto(origin.url);
    const versionBadge = await page.locator('#appVersion').innerText().catch(() => '');
    const profileId = await page.evaluate(fresh => {
      if (fresh) localStorage.setItem('tabphone-bench-profile',crypto.randomUUID());
      return localStorage.getItem('tabphone-bench-profile');
    }, !first);
    assert.ok(profileId && (!first || first.profileId === profileId), 'Lost the browser profile across restart');
    const session = {origin:new URL(page.url()).origin, profileId, browserVersion:browser.version(),
      cache:await page.evaluate(jitCache)};
    if (first && options.warmOpfs)
      assert.ok(session.cache.payloadBytes > 0 && !session.cache.error, 'No persisted OPFS JIT cache before boot');
    if (!pkgDir) {
      await page.selectOption('#guest','0.3.1');
      await page.selectOption('#mode','boot');
    }
    if (options.instantBoot) {
      if (!first) await page.locator('#instantBoot').evaluate(el => { if (!el.checked) el.click(); });
      assert.ok(await page.isChecked('#instantBoot'), 'Instant Boot preference was not preserved');
    }
    const selected = Date.now();
    await page.setInputFiles('#files',files);
    // Disk selection itself triggers Zero-Click. Never press Start or Resume
    // on this path. Cold fallback must not become an instant-boot datapoint.
    if (!resumed) await page.click('#start');
    const start = resumed ? selected : Date.now();
    if (options.frameTrace) {
      await page.waitForFunction(() => typeof window.__tabphoneFrameTrace === 'function', null, {timeout:30000});
    }
    let firstGlass = null, homeAt = null, nextSwipe = 0, nextWake = 0, swipedAt = null, lastLog = 0, vm;
    while (Date.now() - start < Number(process.env.BOOT_MS || 360000)) {
      await page.waitForTimeout(600);
      const t = (Date.now() - start) / 1000;
      const ds = await page.evaluate(() => ({ ...document.querySelector('#screen').dataset }));
      const st = await page.innerText('#status');
      if (st === 'Run failed') {
        const logTail = await page.textContent('#log').catch(() => '');
        console.error('[bench] Run failed log tail:\n' + logTail.slice(-2500));
      }
      assert.notEqual(st, 'Run failed', ds.error || 'Run failed');
      // Re-read after a recovery boot, which can choose another RAM fallback.
      const current = ds.vm ? JSON.parse(ds.vm) : latestMetrics?.vm || await page.evaluate(() => window.__legacyVm);
      if (current && (!vm || vm.cpus !== current.cpus || vm.ramMiB !== current.ramMiB)) {
        vm = current;
        checkGuestVm(vm, options.enforceFullVm);
        console.log('[bench] actual VM', vm);
      }
      if (vm && resumed) assert.equal(vm.restored,true,'Instant Boot fell back to a cold VM');
      if (ds.gpuError) assert.fail(ds.gpuError);
      if (ds.power === 'off' && t >= nextWake) {
        await page.click('[data-key="48"]');
        nextWake = t + 12;
      }
      if (t - lastLog >= 15) {
        lastLog = t;
        const jm = latestMetrics?.jit;
        const dm = latestMetrics?.direct;
        const extra = jm ? ` jit=${jm.attempts || 0}/${jm.hits || 0}/q${jm.asyncQueued || 0} simd=${dm?.simdDiffHits || 0}` : '';
        console.log(`[bench ${t.toFixed(1)}s] status=${st} backend=${ds.backend} frames=${ds.frames || 0} glass=${!!ds.liveGlass}${extra}`);
      }
      if (!ds.frames) continue;
      assert.equal(String(ds.backend).toLowerCase(), 'webgpu', 'Expected OffscreenCanvas directGpu mode');
      if (ds.liveGlass) firstGlass ??= t;
      const ready = ds.liveGlass || (resumed && vm?.restored && ds.checkpoint === 'running');
      const grid = ready ? await gridState(page) : {};
      const full = !!ready && ((grid.icons && grid.wallpaper) || await stockScreen(page, 'home'));
      if (full) {
        homeAt = t;
        console.log(`[bench ${t.toFixed(1)}s] Home Screen reached! frames=${ds.frames}`);
        await page.locator('#screen').screenshot({ path: resolve(captures, 'home-offscreen.png') });
        break;
      }
      if (ds.liveGlass && t >= nextSwipe && ds.power !== 'off' &&
          (grid.locked || await stockScreen(page, 'lock') || t - firstGlass > 45)) {
        console.log(`[bench ${t.toFixed(1)}s] Swiping up (locked=${!!grid.locked})`);
        swipedAt = await page.evaluate(() => {
          const now = performance.now();
          document.querySelector('#swipe').click();
          return now;
        });
        nextSwipe = t + 30;
        // gridState and stockScreen also take screenshots. Keep ALL readback
        // outside [swipedAt + 100, swipedAt + 1600), even on a fast unlock.
        await page.waitForTimeout(1600);
      }
    }
    if (homeAt === null) {
      await page.locator('#screen').screenshot({ path: resolve(captures, 'timeout-boot.png') }).catch(() => {});
      const logTail = await page.textContent('#log').catch(() => '');
      console.log('[bench] Boot timeout log tail:\n' + logTail.slice(-1500));
    }
    assert.ok(homeAt !== null, 'Timed out waiting for Home Screen');
    checkGuestVm(vm, options.enforceFullVm);
    session.homeSec = round(homeAt);
    session.vm = vm;
    const restart = first ? verifyRestart(first,session,vm,options) : null;
    if (options.instantBoot && !first) {
      await page.waitForTimeout(3500);
      return {...session,...await saveCheckpoint(page)};
    }
    await collectTrace();
    if (process.env.LAB_CDP_PROFILE === '1')
      sampler = await workerSampler(browser, origin.url, vm.cpus, rec => cdpRecords.push(rec));

    const box = await page.locator('#screen').boundingBox();
    const returnHome = async (label) => {
      const t0 = Date.now();
      await page.click('#swipe');
      while (Date.now() - t0 < 45000) {
        await page.waitForTimeout(30);
        const g = await gridState(page);
        if (g.icons || await stockScreen(page, 'home')) return Date.now() - t0;
      }
      throw Error(`Return Home timed out from ${label}`);
    };

    await page.waitForTimeout(3500);
    if (process.env.LAB_RB_DIAG_ONLY === '1') {
      await page.locator('#screen').screenshot({ path: resolve(captures, 'diag-home.png') });
      await dragScreen(page, [0.15, 0.50], [0.85, 0.50]);
      await page.waitForTimeout(4500);
      await page.locator('#screen').screenshot({ path: resolve(captures, 'diag-today.png') });
      const gpuLogLines = await page.evaluate(() => (document.querySelector('#log')?.textContent || '').split('\n').filter(l => /\[GPU\]|Pipeline rejected|Rejected Metal|Rejected GPU|RenderBox/i.test(l)));
      writeFileSync(resolve(captures, 'rb-diag.json'), JSON.stringify({ firstGlassSec: firstGlass ? +firstGlass.toFixed(2) : null, homeSec: homeAt ? +homeAt.toFixed(2) : null, rbLogs, gpuLogLines }, null, 2));
      console.log('[rb-diag] saved rbLogs=' + rbLogs.length + ' gpuLogLines=' + gpuLogLines.length);
      return;
    }

    // 1. Open Clock -> Stopwatch -> Digital (30 Hz) AND Analog (60 Hz hands-off!)
    const tClock0 = Date.now();
    await page.mouse.click(box.x + box.width * 0.615, box.y + box.height * 0.466);
    let clockMs = null;
    while (Date.now() - tClock0 < 60000) {
      await page.waitForTimeout(30);
      if (await stockScreen(page, 'clock')) { clockMs = Date.now() - tClock0; break; }
    }
    assert.ok(clockMs !== null, 'Clock did not open');

    await page.waitForTimeout(1200);
    const tSw0 = Date.now();
    await page.mouse.click(box.x + box.width * 0.605, box.y + box.height * 0.925);
    let stopwatchMs = null;
    while (Date.now() - tSw0 < 60000) {
      await page.waitForTimeout(30);
      if (await stockScreen(page, 'stopwatch')) { stopwatchMs = Date.now() - tSw0; break; }
    }
    assert.ok(stopwatchMs !== null, 'Stopwatch did not open');

    await page.waitForTimeout(600);
    await page.mouse.click(box.x + box.width * 0.81, box.y + box.height * 0.505);
    await page.waitForTimeout(2200);
    const swDigStart = await page.evaluate(() => performance.now());
    await page.waitForTimeout(4000);
    const swDigEnd = await page.evaluate(() => performance.now());

    await dragScreen(page, [0.82, 0.30], [0.18, 0.30]);
    await page.waitForTimeout(2200);
    const mSw0 = latestMetrics;
    const swAnaStart = await page.evaluate(() => performance.now());
    await page.waitForTimeout(5000);
    const swAnaEnd = await page.evaluate(() => performance.now());
    const mSw1 = latestMetrics;
    await collectTrace();
    await page.locator('#screen').screenshot({ path: resolve(captures, 'stopwatch-analog-offscreen.png') });
    await dragScreen(page, [0.18, 0.30], [0.82, 0.30]);
    await page.waitForTimeout(400);
    await page.mouse.click(box.x + box.width * 0.81, box.y + box.height * 0.505);
    await page.waitForTimeout(400);
    const returnMs = await returnHome('Stopwatch');
    await page.waitForTimeout(1200);

    // 2. Control Center Liquid Glass + 5s Brightness Slider Drag (~125 Hz pointer rate)
    const tCc0 = Date.now();
    await dragScreen(page, [0.85, 0.04], [0.85, 0.48]);
    let controlCenterMs = null;
    while (Date.now() - tCc0 < 25000) {
      await page.waitForTimeout(30);
      if (await stockScreen(page, 'panel')) { controlCenterMs = Date.now() - tCc0; break; }
    }
    let ccDragStart = null, mCc0 = null, mCc1 = null;
    if (controlCenterMs !== null) {
      await page.waitForTimeout(800);
      mCc0 = latestMetrics;
      const bx = box.x + box.width * 0.605;
      await page.mouse.move(bx, box.y + box.height * 0.48);
      if (sampler) await sampler.start('controlCenter');
      ccDragStart = await page.evaluate(() => performance.now());
      await page.mouse.down();
      const ccBegan = performance.now();
      try {
        while (performance.now() - ccBegan < 5600) {
          const off = (performance.now() - ccBegan) % 1400;
          const p = 1 - Math.abs(1 - off / 700);
          await page.mouse.move(bx, box.y + box.height * (0.50 - 0.14 * p));
          await page.waitForTimeout(4);
        }
      } finally {
        await page.mouse.up();
        if (sampler) await sampler.stop();
      }
      await page.waitForTimeout(400);
      mCc1 = latestMetrics;
      await collectTrace();
      await page.locator('#screen').screenshot({ path: resolve(captures, 'cc-glass-offscreen.png') });
      await returnHome('ControlCenter');
      await page.waitForTimeout(1200);
    }

    // 3. Settings -> Scroll into mid-list first, then 5s Cold Scroll + 5s Warm Scroll
    const tSet0 = Date.now();
    await page.mouse.click(box.x + box.width * 0.615, box.y + box.height * 0.697);
    let settingsMs = null;
    while (Date.now() - tSet0 < 60000) {
      await page.waitForTimeout(30);
      if (await stockScreen(page, 'settings')) { settingsMs = Date.now() - tSet0; break; }
    }
    assert.notEqual(settingsMs, null, 'Settings cold launch timed out');
    console.log(`[bench] Settings cold launch ${settingsMs} ms`);
    await page.waitForTimeout(1000);
    await dragScreen(page, [0.50, 0.72], [0.50, 0.36]);
    await page.waitForTimeout(700);
    const mSet0 = latestMetrics;
    const sx = box.x + box.width * 0.50;
    await page.mouse.move(sx, box.y + box.height * 0.66);
    let scrollWarmStart = null;
    const scrollColdStart = await page.evaluate(() => performance.now());
    await page.mouse.down();
    const sBegan = performance.now();
    try {
      while (performance.now() - sBegan < 11000) {
        if (!scrollWarmStart && performance.now() - sBegan >= 5500) {
          scrollWarmStart = await page.evaluate(() => performance.now());
          if (sampler) await sampler.start('settingsWarm');
        }
        const offset = (performance.now() - sBegan) % 1600;
        const progress = 1 - Math.abs(1 - offset / 800);
        const y = 0.66 - 0.34 * progress;
        await page.mouse.move(sx, box.y + box.height * y);
        await page.waitForTimeout(4);
      }
      await page.mouse.move(sx, box.y + box.height * 0.66);
      await page.waitForTimeout(120);
    } finally {
      await page.mouse.up();
      if (sampler) await sampler.stop();
    }
    await page.waitForTimeout(400);
    const mSet1 = latestMetrics;
    await collectTrace();
    await page.locator('#screen').screenshot({ path: resolve(captures, 'settings-scroll-offscreen.png') });
    await returnHome('Settings');
    await page.waitForTimeout(2600);

    // Verify a settled screen twice. Never relabel a failed drag based on
    // where it happened to land, or assume a missing grid means Today View.
    async function requireScreen(expected, label) {
      const deadline = performance.now() + 5000;
      let actual, consecutive = 0;
      do {
        actual = await homeScreen(page);
        consecutive = actual === expected ? consecutive + 1 : 0;
        if (consecutive === 2) return actual;
        await page.waitForTimeout(150);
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
      if (sampler) await sampler.start(label);
      const before = latestMetrics;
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
          await page.waitForTimeout(4);
        }
        // Push to stroke apex outside the measured window at normal outward speed (~period/2)
        // to verify real page displacement without adding screenshot readback jitter inside the window.
        const apexX = from - travel;
        const apexStepMs = Math.max(20, Math.round(Math.min(900, period / 2) / 18));
        for (let i = 1; i <= 18; i++) {
          await moveX(lastX + (apexX - lastX) * (i / 18));
          await page.waitForTimeout(apexStepMs);
        }
        await page.waitForTimeout(220);
        const beforePix = await strokePixels(page, beforePng);
        let midPng = await page.screenshot({clip:box});
        for (let retry = 0; retry < 2; retry++) {
          const midPix = await strokePixels(page, midPng);
          if (strokeMovement(beforePix, midPix, beforePix).pageMoved) break;
          // SpringBoard can still be exiting a Page-1 right-edge stall right after the loop;
          // nudge gently around apexX (outside the measured window) so the displaced frame lands.
          await moveX(Math.max(0.08, apexX - 0.03));
          await page.waitForTimeout(220);
          await moveX(apexX);
          await page.waitForTimeout(260);
          midPng = await page.screenshot({clip:box});
        }
        sample = {png: midPng, atMs: performance.now() - began};
        lastX = apexX;
        // Ease back slowly outside the measured interval with zero release velocity
        // so Page 1 is never flung into Today View on fast or slow guests.
        for (let i = 1; i <= 24; i++) {
          await moveX(lastX + (from - lastX) * (i / 24));
          await page.waitForTimeout(35);
        }
        await page.waitForTimeout(550);
      } finally {
        await page.mouse.up();
        if (sampler) await sampler.stop();
      }
      await page.waitForTimeout(1000);
      const after = latestMetrics;
      const endScreen = matrix ? await homeScreen(page) : await requireScreen(screen, label + '-end');
      if (matrix && endScreen !== screen) {
        await switchHomeScreen(screen, 0.88, 0.12);
      }
      await page.locator('#screen').screenshot({ path: resolve(captures, label + '-offscreen.png') });
      assert.ok(sample, 'Missed Home mid-stroke sample');
      const afterPng = await page.screenshot({clip:box});
      const movement = strokeMovement(...await Promise.all([beforePng,sample.png,afterPng].map(png => strokePixels(page,png))));
      movement.strokeSampleMs = round(sample.atMs);
      movement.readbackOverlapsWindow = false;
      if (!movement.pageMoved) {
        console.error('[bench] No verified Home displacement', label, movement);
        writeFileSync(resolve(captures,label+'-mid.png'),sample.png);
      }
      await collectTrace();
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
          await page.waitForTimeout(16);
        }
        await page.mouse.up();
        await page.waitForTimeout(1600);
        if (await homeScreen(page) === target) return;
      }
    }

    const pan = await homeDrag('homeIntraPan', 'page1', 0.74, 0.30, 5400, options.intraPeriodMs);
    // Same leftwards, 9 s triangle wave as v25, discarding 500 ms at each end.
    const page1 = await homeDrag('homePage1Drag', 'page1', 0.86, 0.61, 9000, 1800);
    await switchHomeScreen('today', 0.12, 0.90);
    const today = await homeDrag('homeTodayDrag', 'today', 0.86, 0.61, 9000, 1800);

    const defaultMetrics = latestMetrics;
    const defaultStats = cpuBins.at(-1)?.cpu.v26stats ?? null;
    const cacheAtEnd = await page.evaluate(jitCache);
    const primer = options.warmOpfs && !first;
    const matrix = [];
    if (options.gestureMatrix && !primer) {
      // Preserve the default run (including its JIT/Metal warm-up order).
      await switchHomeScreen('page1',0.88,0.12);
      await requireScreen('page1','matrix');
      for (const axis of ['home','settings']) {
        if (axis === 'settings') {
          await page.mouse.click(box.x+box.width*.615,box.y+box.height*.697);
          await page.waitForTimeout(1500);
          // Settings can reopen halfway down the list. Return to the top
          // and require recognizable landmarks before measuring it again.
          for (let i=0; i<10 && !await stockScreen(page,'settings'); i++) {
            await dragScreen(page,[.5,.3],[.5,.85]);
            await page.waitForTimeout(650);
          }
          assert.ok(await stockScreen(page,'settings'), 'Could not verify Settings matrix start');
          await dragScreen(page,[.5,.72],[.5,.36]);
          await page.waitForTimeout(700);
        }
        for (const spec of gestureMatrix().filter(s => s.axis === axis)) {
          const label = [axis,spec.reversalPeriodMs,spec.variant].join('-');
          if (axis === 'home') {
            const drag = await homeDrag(label,'page1',spec.from,spec.travel,9000,spec.periodMs,{matrix:true});
            matrix.push({...spec,...drag});
            continue;
          }
          const move = y => page.mouse.move(sx,box.y+box.height*y);
          await move(spec.from);
          const before = latestMetrics;
          const start = await page.evaluate(() => performance.now());
          await page.mouse.down();
          const began = performance.now();
          try {
            let elapsed;
            while ((elapsed = performance.now()-began) < 9000) {
              const progress = 1-Math.abs(1-2*(elapsed%spec.periodMs)/spec.periodMs);
              await move(spec.from-spec.travel*progress);
              await page.waitForTimeout(4);
            }
            await move(spec.from);
            await page.waitForTimeout(350);
          } finally { await page.mouse.up(); }
          await page.waitForTimeout(600);
          matrix.push({...spec,start,telemetry:diffMetrics(before,latestMetrics)});
          await collectTrace();
        }
        if (axis === 'settings') {
          await returnHome('Settings matrix');
          await page.waitForTimeout(1500);
        }
      }
    }
    if (options.probeHomeX && !primer) {
      // Diagnostic screenshots deliberately happen outside all FPS windows.
      await switchHomeScreen('page1', 0.88, 0.12);
      await requireScreen('page1', 'home-probe-start');
      await moveX(0.86);
      await page.mouse.down();
      try {
        for (const x of [0.7, 0.5, 0.3]) {
          await page.mouse.move(box.x + box.width * x, yDrag, { steps: 10 });
          await page.waitForTimeout(200);
          await page.locator('#screen').screenshot({ path: resolve(captures, `home-page1-x${x}.png`) });
        }
        await page.mouse.move(box.x + box.width * 0.86, yDrag, { steps: 20 });
        await page.waitForTimeout(300);
      } finally {
        await page.mouse.up();
      }
    }

    const { framesMs, timeOrigin, pointerSamples } = await page.evaluate(() => ({ framesMs: window.__framesMs, pointerSamples: window.__pointerSamples, timeOrigin: performance.timeOrigin }));
    const frameLog = await page.evaluate(() => {
      const t = document.querySelector('#log')?.textContent || '';
      return t.split('\n').filter(l => l.includes('frames:') || l.includes('gpu calls:')).slice(-80);
    });
    if (frameLog.length) {
      writeFileSync(resolve(captures, 'ikernel-frames.log'), frameLog.join('\n') + '\n');
      console.log('IKERNEL FRAME LOG (last 35 lines):\n' + frameLog.slice(-35).join('\n'));
    }
    const act = (s, e) => s && e ? summarizeActivity(timeOrigin + s, timeOrigin + e) : null;
    await collectTrace();
    const turns = pointerTurns(pointerSamples);
    const guestTurns = trace ? deliveredTurns(pointerSamples,trace.events) : null;
    const windowAt = (s, e) => {
      const result = summarizeWindow(framesMs,s,e,turns,trace?.events,guestTurns);
      if (!options.frameTrace && !options.gestureMatrix) result.gapsNearReversal = result.reversalsMs = null;
      const samples = bins => bins.filter(b => b.at >= timeOrigin+s && b.at < timeOrigin+e);
      // LABMETRICS is sampled every 2s and LABCPU every 200ms. Record
      // the actual span; no interpolation or mixing adjacent windows.
      const m = samples(metricBins), c = samples(cpuBins);
      if (m.length >= 2) result.counters = {durationMs:m.at(-1).at-m[0].at,
        ...counterDelta(m[0].metrics,m.at(-1).metrics)};
      if (c.length >= 2) {
        result.cpuSampleMs = round(c.at(-1).at-c[0].at);
        result.v26stats = statsDelta(c[0].cpu.v26stats,c.at(-1).cpu.v26stats);
      }
      return result;
    };
    const homeWindow = ({start, startScreen, endScreen, movement}, offset = 500, duration = 8000) => ({
      ...windowAt(start+offset,start+offset+duration), startScreen, endScreen, ...movement,
    });
    const finalVm = await page.evaluate(() => document.querySelector('#screen').dataset.vm);
    if (finalVm) {
      const actual = JSON.parse(finalVm);
      checkGuestVm(actual,options.enforceFullVm);
      assert.deepEqual(actual,vm,'VM changed during the benchmark');
    }
    assert.ok(kernelPath, 'Did not observe a kernel fetch');
    const response = await fetch(origin.url+kernelPath);
    assert.ok(response.ok,'Unable to read kernel types');
    let kernel = new Uint8Array(await response.arrayBuffer());
    if (kernelPath === 'unkernel' && vm.cpus > 1) {
      const {smpKernelFromBundle} = await import('./vendor/js/core/kpatch.ts');
      kernel = await smpKernelFromBundle(kernel) ?? kernel;
    }
    const model = wasmTypes(kernel);
    for (const field of ['memoryType','tableType']) {
      if (vm[field]) assert.equal(vm[field],model[field],'VM disagrees with kernel '+field);
    }
    session.kernelSha256 = createHash('sha256').update(kernel).digest('hex');
    if (first?.kernelSha256) assert.equal(session.kernelSha256,first.kernelSha256,'Kernel changed on restart');
    const opfs = {...opfsMetrics(defaultMetrics), atStart:session.cache, atEnd:cacheAtEnd};
    if (restart && options.warmOpfs) {
      // Prewarming alone does not demonstrate that a single region was
      // requested. Older packages leave both dedicated counters null.
      opfs.hitsVerified = opfs.uniqueHits !== null && opfs.uniqueHits > 0;
      opfs.deliveriesVerified = opfs.deliveries !== null && opfs.deliveries > 0;
      opfs.warmReuseVerified = opfs.hitsVerified && opfs.deliveriesVerified;
      if (!opfs.warmReuseVerified) console.warn('[bench] Unverified OPFS hits or deliveries', opfs);
    }
    const result = {
      offscreenDirectGpu: true,
      mode, origin:session.origin, browserVersion:session.browserVersion, ...model,
      kernelSha256:session.kernelSha256,
      ...(restart ?? {}), opfs, v27:counters(defaultMetrics),
      ...(matrix.length ? {gestureMatrix:matrix.map(({start,telemetry,movement,...spec}) => ({
        ...spec,telemetry,...movement,...windowAt(start+500,start+8500),
      }))} : {}),
      options, timeOrigin, vm, cpus: vm.cpus, ramMiB: vm.ramMiB,
      versionBadge,
      package: pkgDir || 'lab-server',
      firstGlassSec: firstGlass === null ? null : round(firstGlass),
      homeSec: +homeAt.toFixed(2),
      clockMs,
      stopwatchMs,
      returnMs,
      controlCenterMs,
      settingsMs, settingsColdLaunchMs: settingsMs,
      unlockAnim: swipedAt ? windowAt(swipedAt + 100, swipedAt + 1600) : null,
      stopwatchDigital: windowAt(swDigStart, swDigEnd),
      stopwatchAnalog60Hz: windowAt(swAnaStart, swAnaEnd),
      controlCenterDrag5s: ccDragStart ? windowAt(ccDragStart + 400, ccDragStart + 5400) : null,
      settingsScrollCold5s: scrollColdStart ? windowAt(scrollColdStart + 400, scrollColdStart + 5400) : null,
      settingsScrollWarm5s: scrollWarmStart ? windowAt(scrollWarmStart, scrollWarmStart + 5000) : null,
      homeIntraPan5s: homeWindow(pan, 400, 5000),
      homePage1Drag8s: homeWindow(page1),
      homeTodayDrag8s: homeWindow(today),
      telemetry: {
        analogStopwatch: diffMetrics(mSw0, mSw1),
        controlCenter: diffMetrics(mCc0, mCc1),
        settingsScroll: diffMetrics(mSet0, mSet1),
        homeIntraPan: pan.telemetry,
        homePage1Drag: page1.telemetry,
        homeTodayDrag: today.telemetry,
      },
      finalMetrics: defaultMetrics ? {
        jit: defaultMetrics.jit || null,
        gpu: defaultMetrics.gpu || null,
        opfs: defaultMetrics.opfs || null,
        v26stats:defaultStats,
        pipelines: defaultMetrics.gpu?.pipelines || null,
        bgMissReasons: defaultMetrics.gpu?.bindGroupMissReasons || null,
        recycledTextures: defaultMetrics.gpu?.recycledTextures || 0,
        displayFastWakes: defaultMetrics.gpu?.displayFastWakes || 0,
        displayWaitTimeouts: defaultMetrics.gpu?.displayWaitTimeouts || 0,
        unstagedPresents: defaultMetrics.gpu?.unstagedPresents || 0,
      } : null,
      ...(activityBins.length ? {
        activity: {
          controlCenterDrag5s: act(ccDragStart + 400, ccDragStart + 5400),
          settingsScrollWarm5s: act(scrollWarmStart, scrollWarmStart + 5000),
          homeIntraPan5s: act(pan.start + 400, pan.start + 5400),
          homePage1Drag8s: act(page1.start + 500, page1.start + 8500),
          homeTodayDrag8s: act(today.start + 500, today.start + 8500),
        },
      } : {}),
      ...(cdpRecords.length ? { cdpProfile: cdpRecords } : {}),
      ...(liftoffWarm.length ? { liftoffWarm } : {}),
      ...(rbLogs.length ? { rbLogs } : {}),
    };
    const gpuLogLines = await page.evaluate(() => {
      const t = document.querySelector('#log')?.textContent || '';
      return t.split('\n').filter(l => /\[GPU\]|Pipeline rejected|Rejected Metal|Rejected GPU|RenderBox/i.test(l)).slice(-200);
    }).catch(() => []);
    if (gpuLogLines.length) result.gpuLogLines = gpuLogLines;
    if (trace) {
      result.frameTrace = 'frame-trace.json';
      result.traceDropped = trace.dropped;
      const counts = result.traceEventCounts = {};
      for (const {kind} of trace.events) counts[kind] = (counts[kind] ?? 0) + 1;
      writeFileSync(resolve(captures,result.frameTrace),JSON.stringify(trace));
    }
    if (cpuBins.length) {
      result.cpuSamples = 'cpu.jsonl';
      writeFileSync(resolve(captures,result.cpuSamples),cpuBins.map(row => JSON.stringify(row)).join('\n')+'\n');
    }
    const checks = suiteChecks(result);
    Object.assign(result,checks);
    writeFileSync(resolve(captures,'fps-results.json'),JSON.stringify(result,null,2));
    console.log('[bench]',mode, {captures,vm,...model,opfs,...checks});
    if (!primer) assert.ok(result.valid,'Invalid FPS windows: '+[...checks.missingWindows,...checks.invalidStrokes].join(', '));
    if (process.env.LAB_ENGINE === 'v26stats' && !pkgDir)
      assert.ok(defaultStats,'No v26stats samples from diagnostic engine');
    return session;
  } finally {
    await sampler?.close().catch(() => {});
    try { await context?.close(); } finally { await origin.close(); }
  }
}

export async function experiment(options, captures, run) {
  const profile = mkdtempSync(resolve(tmpdir(),'tabphone-v27-'));
  try {
    let first;
    if (options.warmOpfs || options.instantBoot) {
      first = await run({profile,captures:resolve(captures,'cold')});
      assert.ok(first,'Missing cold session');
    }
    return await run({profile,captures,first});
  } finally {
    rmSync(profile,{recursive:true,force:true,maxRetries:3});
  }
}

async function main() {
  process.chdir(fileURLToPath(new URL('.',import.meta.url)));
  if (process.argv[2] === '--lab-origin') return labOrigin();
  const options = benchOptions(process.argv.slice(2),process.env);
  if (process.env.LAB_RB_DIAG_ONLY === '1' && (options.instantBoot || options.warmOpfs || options.gestureMatrix))
    throw Error('LAB_RB_DIAG_ONLY cannot run the full suite');
  const {chromium} = await import('playwright-core');
  const captures = resolve(process.env.LAB_CAPTURES || 'tmp/v27-fps');
  const pkgDir = process.env.LAB_PACKAGE ? resolve(process.env.LAB_PACKAGE) : null;
  await experiment(options,captures,args => measure({...args,chromium,options,pkgDir}));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
