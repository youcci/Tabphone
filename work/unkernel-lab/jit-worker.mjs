// SPDX-License-Identifier: AGPL-3.0-only
// Dedicated background WebAssembly JIT compiler + 2-lane UI-priority scheduler +
// direct UI-cluster broadcast + LZ4-compressed local OPFS hot JIT prewarm cache
// for Tabphone v14. Runs WebAssembly.compile() off vCPU threads, prioritizes
// UI/compositor/foreground-app CPUs (2..11) ahead of background daemons, shares
// canonical compiled modules directly across cluster siblings with zero CPU 0 hop,
// and stores hot UI + boot Wasm modules in OPFS via lz4.wasm.

import { initLz4Wasm, lz4Compress, lz4Decompress } from './lz4.mjs';
import { PROBE_CHAIN, mergeSteps, mergeWasmModules } from './wasm-supermerge.mjs';
import { colorModule, firstBgCpu, foregroundCpu, jitCounters, liveCpus, liveHeader, liveSlots } from './modules.mjs';
import { createEmitter, isRegion } from './jit-emitter.mjs';

const DIR_NAME = 'tabphone-v10-jit-cache';
const FORMAT_VERSION = 3; // files of any other version are emptied at start
const RECORD_MAGIC = 0x54504a33; // 'TPJ3'
const FLAG_LZ4 = 1;
const RECORD_HDR = 28; // [magic, keyHi, keyLo, rawLen, flags, compLen, cpuMask]
const MASK_AT = 24; // cpuMask: bit n is set once CPU n has asked for the region
const MAX_OPFS_BYTES = 32 * 1024 * 1024;
const MAX_OPFS_ENTRIES = 16384;
// Dedicated post-boot UI-only OPFS JIT shard so hot SpringBoard/Control Center/
// Settings/Maps/Safari super-modules are NEVER crowded out by early-boot daemons!
const MAX_UI_OPFS_BYTES = 16 * 1024 * 1024;
const MAX_UI_OPFS_ENTRIES = 8192;
const MAX_MEM_CACHE = 24576;
const PREWARM_BATCH = 32;
const FALLBACK_SETTLE_MS = 180000;
const MAX_CONCURRENT_HI = 8;
const MAX_CONCURRENT_LO_BOOT = 8;
const MAX_CONCURRENT_LO_POST = 4;
const ENABLE_CLUSTER_BROADCAST = true;
const MAX_CLUSTER_QUEUE = 128;
const SUPER_BATCH_MAX = 32;
const SUPER_BATCH_BYTES = 384 * 1024;
const SUPER_BATCH_FLUSH_NOW = 8;
const SUPER_BATCH_WAIT_MS = 2;
const UI_OPFS_FLUSH_MIN = 16;
const WRITE_DELAY_MS = 2500;
const WRITE_BATCH = 128; // records per log and step while nothing else goes on,
const WRITE_BATCH_BUSY = 16; // and during a touch or compiles, where a step must stay below a millisecond
const DIRTY_MAX = 4 * 1024 * 1024; // LAB_OPFS_FG_DEFER: with this much unwritten,
const DEFER_MAX_MS = 15000; // or nothing written for so long, a busy phone gets one write
const DRIP_BYTES = 64 * 1024; // of this size
const BG_WAIT_MS = 100; // LAB_JIT_FG_PRIO: how long running foreground compiles hold the background back
const PREWARM_WAIT_MS = 8; // the same for each batch of stored regions, which the boot needs as well
const COMPILE_TIMEOUT_MS = 5000; // LAB_JIT_FG_PRIO: compiles take milliseconds. One that takes this long will not end.
const COMPILE_GIVE_UP_MS = 15000; // the same without it: longer, because a host that is only busy must not lose any
const PROFILE_MAX = 1024;
const UI_MASK = 0xffc; // CPUs 2..11

const UI_CLUSTERS = [
  [2, 3, 4],      // backboardd / compositor
  [5, 6, 7],      // SpringBoard
  [8, 9, 10, 11], // foreground .app
];

function clusterSiblings(cpuId) {
  if (cpuId >= 2 && cpuId <= 4) return UI_CLUSTERS[0];
  if (cpuId >= 5 && cpuId <= 7) return UI_CLUSTERS[1];
  if (cpuId >= 8 && cpuId <= 11) return UI_CLUSTERS[2];
  return null;
}

const enc = new TextEncoder();
const lz4Hash = new Int32Array(1 << 14);
const lz4Scratch = new Uint8Array(65536 + 512);
let lz4Ready = false;
let lz4LoadPromise = null;

async function ensureLz4() {
  if (lz4Ready) return true;
  if (!lz4LoadPromise) {
    lz4LoadPromise = (async () => {
      if (typeof fetch !== 'function' || typeof WebAssembly?.compile !== 'function') return false;
      try {
        const res = await fetch(new URL('./lz4', import.meta.url));
        if (!res.ok) return false;
        const mod = await WebAssembly.compile(await res.arrayBuffer());
        lz4Ready = initLz4Wasm(mod);
        return lz4Ready;
      } catch {
        return false;
      }
    })();
  }
  return lz4LoadPromise;
}

// Local deduplicated Promise<WebAssembly.Module> cache keyed by 64-bit fingerprint.
const compiled = new Map();
const ports = new Map(); // cpuId -> MessagePort
const prewarmedItems = []; // entries loaded from OPFS, for late-attaching CPUs
const clusterPending = new Map(); // cpuId -> Array<{key, bytes, module}>
let clusterFlushTimer = null;

// 2-lane priority compile queues: UI cluster (2..11) preempts background CPUs post-boot.
// With LAB_JIT_FG_PRIO, CPU 0 is in the first lane too (job.fg).
const hiQueue = [];
const loQueue = [];
let activeHi = 0;
let activeLo = 0;

let shardId = 0;
let shardCount = 1;
let superMergeEnabled = true;
let proactiveCluster = false;
let offThreadWarm = true;
let bootSuperWaitMs = SUPER_BATCH_WAIT_MS;
let postSuperWaitMs = 0;
let maxConcurrentHiPost = MAX_CONCURRENT_HI;
let loTouchPause = false;
let superBackpressure = false;
let eventYield = false;
let offvcpuEmit = false;
let seedMigrate = true;
let fgPrio = false;
let heldAt = -1; // when a background request last had to wait for the foreground
let opfsFgDefer = false;
let bgBootSkip = false;
const bootHeld = new Map(); // `cpu:slot` -> the last request of a background CPU for it, until boot has settled
let colorMod = 0; // LAB_MODULE_COLORING: how many offsets there are, 0 = off
let colorUiOnly = false;
let colorMaxMerge = 0; // a larger super-module spreads its regions by itself
let deferSince = 0; // when writes started to wait for the phone to be quiet
let emitter = null;
let emitterLoadPromise = null;
let emitterStamps = null;
let jitRam = null;
let superBatchTimer = null;
let loResumeTimer = null;
let live = null; // { pack: '0' | '1' | 'auto', packN, stableMs, pretier, calls, budgetMs, dedup }, and from
// LAB_TF_BEFORE_INSTALL { tfBeforeInstall, tfInstallCapMs, tfFreshCapMs }, from LAB_TF_ACTIVE_TIERUP
// { tfActiveTierup, tfActiveBudgetMs, tfActivePaceMs }, and from LAB_TF_UI_WAIT
// { tfUiWait, tfUiCapMs, tfUiCalls, tfUiSliceMs }
let counters = null; // Int32Array indexed by jitCounters
let slotView = null; // Int32Array [gen, slot, id] per table slot of each UI CPU, written by the vCPUs
const queued = new Map(); // key -> queued job that later identical requests join
const byId = new Map(); // entry id -> entry in `compiled`
let lastId = 0;

function count(name, n = 1) {
  if (counters) Atomics.add(counters, jitCounters.indexOf(name), n);
}

// Tiny 1-page (64 KiB) shared dummy memory + 1-slot dummy table matching the
// exact import signature emitted by jitcore.zig (mem32 shared max 65536).
// Calling fn(0n, 0n, 0n, 0n) inside jit-worker.mjs triggers V8's lazy Liftoff
// machine-code compilation OFF the guest vCPU thread into the shared
// WebAssembly.Module NativeModule (~150x faster installation on vCPU workers!).
let warmMem32 = null;
let warmTable32 = null;
let warmMem64 = null;
let warmTable64 = null;
let warmPrefer64 = false;
let warmOk = 0;
let warmFail = 0;
let superBatches = 0;
let superMerged = 0;

function ensureWarmEnv(use64 = true) {
  if (!use64) {
    if (!warmMem32) {
      warmMem32 = new WebAssembly.Memory({ initial: 1, maximum: 65536, shared: true });
      warmTable32 = new WebAssembly.Table({ initial: 1, element: 'anyfunc' });
    }
    return { env: { memory: warmMem32, table: warmTable32 } };
  }
  if (!warmMem64) {
    warmMem64 = new WebAssembly.Memory({ initial: 1n, maximum: 262144n, shared: true, address: 'i64' });
    warmTable64 = new WebAssembly.Table({ initial: 1n, element: 'anyfunc', address: 'i64' });
  }
  return { env: { memory: warmMem64, table: warmTable64 } };
}

function warmInstance(module) {
  try {
    return new WebAssembly.Instance(module, ensureWarmEnv(warmPrefer64));
  } catch {
    try {
      const alt = !warmPrefer64;
      const inst = new WebAssembly.Instance(module, ensureWarmEnv(alt));
      warmPrefer64 = alt;
      return inst;
    } catch {
      return null;
    }
  }
}

function prewarmModuleOffThread(module, exportNames) {
  if (!offThreadWarm || !exportNames || !exportNames.length) return null;
  const inst = warmInstance(module);
  if (!inst) {
    warmFail++;
    return null;
  }
  try {
    for (let i = 0; i < exportNames.length; i++) {
      const fn = inst.exports[exportNames[i]];
      if (typeof fn === 'function') fn(0n, 0n, 0n, 0n);
    }
    warmOk += exportNames.length;
  } catch {
    warmFail++;
  }
  return inst;
}

/** An append-only OPFS file of records. `count` includes the queued ones. */
const newLog = (syncAt) => ({ handle: null, end: 0, count: 0, maxBytes: 0, maxEntries: 0, queue: [], unsynced: 0, syncAt });
const uiLog = newLog(UI_OPFS_FLUSH_MIN);
const bootLog = newLog(128);
const saved = new Map(); // key -> { key, bytes, mask, uses, log, at, queued }: its record, bytes until it is written at `at`.
// `unused`: loaded and compiled, and no CPU has asked for it yet.
let opfsOn = false;
let identity = ''; // what the cache files were made for
let profileHandle = null;
let profileDirty = false;
let cacheBytes = 0; // size of each CPU's own module cache
const sentBytes = new Float64Array(32); // stored code sent to each CPU
let bootSettled = false;
let jitReady = null;
let touchActiveView = null;
const lastWake = new Float64Array(32);
const pendingWakeTimers = new Array(32).fill(null);
let writeTimer = null;
let settleTimer = null;
let settling = false; // the records from boot are being written out

function dropCompiled(key) {
  byId.delete(compiled.get(key)?.id);
  compiled.delete(key);
}

function rememberCompiled(key, entry) {
  dropCompiled(key);
  while (compiled.size >= MAX_MEM_CACHE) dropCompiled(compiled.keys().next().value);
  entry.key = key;
  entry.id = ++lastId * 4 + shardId; // at most 4 shards, so no two of them share an id
  entry.solo = entry.exportName === 'f'; // alone in its module, so worth packing
  entry.postBoot = bootSettled;
  entry.uses = 0; // by UI CPUs after boot, counted for LAB_TF_ACTIVE_TIERUP
  entry.promise.then((module) => { entry.module = module; }, () => {});
  byId.set(entry.id, entry);
  compiled.set(key, entry);
}

function bytesEqual(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  const n = a.byteLength;
  let i = 0;
  if (n >= 4) {
    const av = new DataView(a.buffer, a.byteOffset, n);
    const bv = new DataView(b.buffer, b.byteOffset, n);
    for (; i + 4 <= n; i += 4) if (av.getUint32(i, true) !== bv.getUint32(i, true)) return false;
  }
  for (; i < n; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Note that a CPU used a region: save it, or add the CPU to the record there is. `bytes` may be missing for the latter. */
function persist(key, bytes, cpuId, uses = 1) {
  if (live?.tfActiveTierup) noteUse(key, cpuId, uses);
  if (!opfsOn) return;
  const bit = 1 << cpuId;
  let rec = saved.get(key);
  if (rec?.unused) {
    rec.unused = false;
    count('opfsUniqueHits');
  }
  if (!rec) {
    const log = bootSettled && bit & UI_MASK ? uiLog : bootLog;
    if (!bytes || bytes.byteLength < 64 || bytes.byteLength > 65536 || log.count >= log.maxEntries) return;
    log.count++;
    rec = { key, bytes, mask: 0, uses: 0, log, at: -1, queued: false };
    saved.set(key, rec);
  }
  if (profileHandle && bit & UI_MASK) {
    rec.uses += uses;
    profileDirty = true;
  }
  if (!(rec.mask & bit)) {
    rec.mask |= bit;
    if (!rec.queued) rec.log.queue.push(rec);
    rec.queued = true;
  }
  // What boot compiles is written once it has settled.
  if (bootSettled && (rec.queued || profileDirty)) scheduleWrite();
}

function encodeRecord({ key, bytes, mask }) {
  const rawLen = bytes.byteLength;
  const comp = rawLen >= 128 ? lz4Compress(bytes, lz4Hash, lz4Scratch, rawLen - 16) : null;
  const payload = comp || bytes;
  const rec = new Uint8Array(RECORD_HDR + payload.byteLength);
  const dv = new DataView(rec.buffer);
  [RECORD_MAGIC, Number(key >> 32n), Number(key & 0xffffffffn), rawLen, comp ? FLAG_LZ4 : 0, payload.byteLength, mask]
    .forEach((word, i) => dv.setUint32(i * 4, word, true));
  rec.set(payload, RECORD_HDR);
  return rec;
}

/** Write out up to `max` queued records, the new ones as one append. */
function writeLog(log, max) {
  const put = (bytes, at) => {
    if (log.handle.write(bytes, { at }) !== bytes.byteLength) throw Error('Short OPFS write');
    count('opfsBytesWritten', bytes.byteLength);
  };
  const parts = [];
  let end = log.end;
  for (const rec of log.queue.splice(0, max)) {
    rec.queued = false;
    if (rec.at >= 0) { // written before, and used by one more CPU since
      const mask = new Uint8Array(4);
      new DataView(mask.buffer).setUint32(0, rec.mask, true);
      put(mask, rec.at + MASK_AT);
      log.unsynced++;
      continue;
    }
    const part = encodeRecord(rec);
    if (end + part.byteLength > log.maxBytes) {
      log.maxEntries = 0; // full: take no more
      saved.delete(rec.key);
      continue;
    }
    parts.push(part);
    rec.at = end;
    rec.bytes = null;
    end += part.byteLength;
  }
  if (!parts.length) return;
  const block = new Uint8Array(end - log.end);
  let at = 0;
  for (const part of parts) {
    block.set(part, at);
    at += part.byteLength;
  }
  put(block, log.end);
  log.end = end;
  log.unsynced += parts.length;
}

function syncLog(log) {
  log.unsynced = 0;
  log.handle.flush();
  count('opfsFlushCount');
}

/** The timer is never pushed back, so that a long drag cannot keep new regions from being written. */
function scheduleWrite(ms = WRITE_DELAY_MS) {
  writeTimer ??= setTimeout(writeStep, ms);
}

/** How many records from the front of a queue make up one write of DRIP_BYTES at most, or a single record. */
function dripSize(queue) {
  let n = 0;
  let bytes = 0;
  while (n < Math.min(queue.length, WRITE_BATCH_BUSY)) {
    bytes += RECORD_HDR + (queue[n].at < 0 ? queue[n].bytes.byteLength : 0);
    if (n && bytes > DRIP_BYTES) break;
    n++;
  }
  return n;
}

/** LAB_OPFS_FG_DEFER, for a busy phone: write nothing, unless what waits is too much or too old. */
function deferWrites() {
  const waiting = [...uiLog.queue, ...bootLog.queue];
  if (!waiting.length && !profileDirty && !uiLog.unsynced && !bootLog.unsynced) return; // flushed meanwhile
  const now = performance.now();
  deferSince ||= now;
  const dirty = waiting.reduce((n, rec) => n + (rec.at < 0 ? rec.bytes.byteLength : 4), 0);
  if (waiting.length && (dirty >= DIRTY_MAX || now - deferSince >= DEFER_MAX_MS)) {
    const log = uiLog.queue.length ? uiLog : bootLog;
    writeLog(log, dripSize(log.queue));
    deferSince = now;
  } else {
    count('opfsWritesDeferred');
  }
  scheduleWrite(500);
}

function writeStep() {
  writeTimer = null;
  if (!opfsOn) return;
  const calm = !busy();
  try {
    if (opfsFgDefer && !calm) {
      deferWrites();
      return;
    }
    deferSince = 0;
    for (const log of [uiLog, bootLog]) writeLog(log, calm || settling ? WRITE_BATCH : WRITE_BATCH_BUSY);
    if (uiLog.queue.length + bootLog.queue.length) {
      scheduleWrite(calm || settling ? 20 : 500);
      return;
    }
    settling = false;
    if (calm) { // an fsync can take tens of milliseconds
      for (const log of [uiLog, bootLog]) if (log.unsynced >= (opfsFgDefer ? 1 : log.syncAt)) syncLog(log);
      saveProfile();
    } else if (profileDirty) {
      scheduleWrite();
    }
  } catch {
    opfsOn = false; // no space left. What was written stays valid.
  }
}

/** Write out everything now, whatever else goes on: the page may be about to go away. */
function flushWrites() {
  if (!opfsOn) return;
  deferSince = 0;
  try {
    for (const log of [uiLog, bootLog]) while (log.queue.length) writeLog(log, WRITE_BATCH);
    saveProfile();
    // The slow part last: what has been written outlives the page without it.
    for (const log of [uiLog, bootLog]) if (log.unsynced) syncLog(log);
    profileHandle?.flush();
  } catch {
    opfsOn = false;
  }
}

function flushClusterBroadcasts() {
  clusterFlushTimer = null;
  for (const [sib, items] of clusterPending) {
    if (!items.length) continue;
    const target = ports.get(sib);
    if (!target) {
      items.length = 0;
      continue;
    }
    const batch = items.splice(0, 16);
    try {
      target.postMessage({ t: 'prewarm-batch', cluster: true, items: batch });
    } catch {
      items.length = 0;
    }
  }
  for (const items of clusterPending.values()) {
    if (items.length) {
      clusterFlushTimer = setTimeout(flushClusterBroadcasts, 4);
      break;
    }
  }
}

function broadcastToCluster(cpuId, key, entry) {
  if (!ENABLE_CLUSTER_BROADCAST || !bootSettled) return;
  const sibs = clusterSiblings(cpuId);
  if (!sibs) return;
  let queued = false;
  for (const sib of sibs) {
    if (sib === cpuId) continue;
    const bit = 1 << sib;
    if (entry.bmask & bit) continue;
    if (!ports.has(sib)) continue;
    entry.bmask |= bit;
    let q = clusterPending.get(sib);
    if (!q) {
      q = [];
      clusterPending.set(sib, q);
    }
    if (q.length < MAX_CLUSTER_QUEUE) {
      q.push({ key, bytes: entry.bytes, module: entry.module, exportName: entry.exportName, id: entry.id });
      queued = true;
    }
  }
  if (queued && !clusterFlushTimer) {
    clusterFlushTimer = setTimeout(flushClusterBroadcasts, 2);
  }
}

function ensureEmitter() {
  if (emitter) return Promise.resolve(emitter);
  if (!offvcpuEmit) return Promise.resolve(null);
  if (!emitterLoadPromise) {
    emitterLoadPromise = (async () => {
      if (typeof fetch !== 'function' || typeof WebAssembly?.compile !== 'function') return null;
      try {
        const res = await fetch(new URL('./jit-emitter', import.meta.url));
        if (!res.ok) return null;
        const mod = await WebAssembly.compile(await res.arrayBuffer());
        emitter = createEmitter(mod);
        if (emitterStamps && shardId >= 0 && shardId < emitterStamps.length) {
          Atomics.store(emitterStamps, shardId, emitter.stamp | 0);
        }
        return emitter;
      } catch {
        return null;
      }
    })();
  }
  return emitterLoadPromise;
}

function toWasm(bytes) {
  if (!isRegion(bytes)) return bytes;
  if (!emitter) throw Error('Off-vCPU emitter not ready');
  return emitter.toModule(bytes);
}

function ringDoorbell(cpuId) {
  if (!jitReady) return;
  if (eventYield) {
    Atomics.or(jitReady, cpuId, 2);
    const word = Atomics.load(jitReady, 16 + cpuId) >>> 2;
    if (word && jitRam) {
      Atomics.or(jitRam, word, 1 << 27);
      Atomics.notify(jitRam, word);
    }
  } else {
    Atomics.store(jitReady, cpuId, 1);
  }
}

function wakeUiCpu(cpuId, isHi) {
  if (!jitReady || !bootSettled || !isHi || cpuId < 0 || cpuId >= 32) return;
  const now = performance.now();
  const elapsed = now - lastWake[cpuId];
  if (elapsed >= 2.0) {
    if (pendingWakeTimers[cpuId]) {
      clearTimeout(pendingWakeTimers[cpuId]);
      pendingWakeTimers[cpuId] = null;
    }
    lastWake[cpuId] = now;
    ringDoorbell(cpuId);
  } else if (!pendingWakeTimers[cpuId]) {
    const delay = Math.max(1, Math.ceil(2.0 - elapsed));
    pendingWakeTimers[cpuId] = setTimeout(() => {
      pendingWakeTimers[cpuId] = null;
      if (jitReady && bootSettled) {
        lastWake[cpuId] = performance.now();
        ringDoorbell(cpuId);
      }
    }, delay);
  }
}

/** For a reply: whether V8 has TurboFan code for the region already. */
function tfReady(entry) {
  if (entry.turbofan) count('tfBeforeInstall');
  return !!entry.turbofan;
}

/** These compiles failed: their slots must not wait any longer. */
function refuse(jobs) {
  for (const { port, slot, gen, key } of jobs) {
    try { port.postMessage({ t: 'compile-error', slot, gen, key }); } catch {}
  }
}

function sendCompiled(job, entry, cached) {
  const { cpuId, port, slot, gen, key, bytes, hot, other, isHi } = job;
  const { module, exportName, id } = entry;
  // The request's own copy of cached code goes back without another copy.
  const xfer = bytes !== entry.bytes && bytes.byteLength === bytes.buffer.byteLength ? [bytes.buffer] : [];
  try {
    port.postMessage({ t: 'compiled', slot, gen, key, bytes, module, exportName, other: !!other, hot: !!hot, cached, id, opfs: !!entry.rec, tfReady: tfReady(entry) }, xfer);
  } catch {
    refuse([job]);
  }
  wakeUiCpu(cpuId, isHi);
  if (isHi && (proactiveCluster || other || cached)) broadcastToCluster(cpuId, key, entry);
}

/** Answer a request for code that is compiled already, or being compiled for another one. */
function answerCached(job, entry) {
  const { cpuId, key, isHi } = job;
  entry.bmask |= 1 << cpuId;
  if (bootSettled && isHi) entry.postBoot = true;
  entry.promise.then(
    () => {
      persist(key, entry.bytes, cpuId);
      install([entry], null, [job], () => sendCompiled(job, entry, true));
    },
    // If its super-module failed, it is compiled alone by now. Alone it would only fail again.
    () => (entry.solo ? refuse([job]) : startCompileJob(job)),
  );
}

/** What V8 gets to compile for a region that the CPUs in `mask` want. The caches and OPFS keep the bytes that it came with. */
const colored = (bytes, key, mask) => colorModule(bytes, key, colorUiOnly && !(mask & (1 << firstBgCpu) - 1) ? 0 : colorMod, counters);
const coloredMerge = (res, key, mask) => (res.merged.length <= colorMaxMerge ? colored(res.bytes, key, mask) : res.bytes);

/** Compile one region alone. With `guard`, and if V8 takes that, `entry` learns how to promote it. */
async function compileAlone(raw, key, mask, entry, guard) {
  const res = guard ? mergeWasmModules([raw], true) : null;
  if (res) {
    try {
      const module = await WebAssembly.compile(colored(res.bytes, key, mask));
      const { tiers, size } = res.merged[0];
      Object.assign(entry, { tiers, size });
      return module;
    } catch {
      // Compile what kwemu emitted.
    }
  }
  return WebAssembly.compile(colored(raw, key, mask));
}

/** A compile that never ends fails after a while, so that it gives back its place and its slots. */
function inTime(compile) {
  let timer;
  const limit = fgPrio ? COMPILE_TIMEOUT_MS : COMPILE_GIVE_UP_MS;
  const late = new Promise((_, reject) => { timer = setTimeout(reject, limit, Error('Compile timed out')); });
  return Promise.race([compile, late]).finally(() => clearTimeout(timer));
}

function compileEnded(fg) {
  if (fg) activeHi = Math.max(0, activeHi - 1);
  else activeLo = Math.max(0, activeLo - 1);
}

function startCompileJob(job) {
  const { cpuId, key, bytes, hot, isHi, fg } = job;
  const existing = compiled.get(key);
  if (existing && bytesEqual(existing.bytes, bytes)) {
    answerCached(job, existing);
    return;
  }
  const copy = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let raw;
  try {
    raw = toWasm(copy);
  } catch {
    refuse([job]);
    return;
  }
  const entry = { bytes: copy, exportName: 'f', bmask: 1 << cpuId };
  entry.promise = inTime(compileAlone(raw, key, entry.bmask, entry, pretierable(isHi)));
  rememberCompiled(key, entry);
  if (fg) activeHi++;
  else activeLo++;
  entry.promise.then(
    (module) => {
      compileEnded(fg);
      if (hot || isHi) persist(key, copy, cpuId);
      install([entry], prewarmModuleOffThread(module, ['f']), [job], () => sendCompiled(job, entry, false));
      pumpQueues();
    },
    () => {
      compileEnded(fg);
      if (compiled.get(key) === entry) dropCompiled(key); // the next request may try again
      refuse([job]);
      pumpQueues();
    },
  ).catch(() => refuse([job])); // whatever went wrong, the slot must hear of it
}

function startSuperBatch(jobs, fg) {
  // Resolve already-cached jobs and deduplicate identical keys within the batch.
  const unique = []; // { key, copy, jobs: [job,...], hot, isHi }
  const byKey = new Map();
  let batchBytes = 0;

  for (const job of jobs) {
    const existing = compiled.get(job.key);
    if (existing && bytesEqual(existing.bytes, job.bytes)) {
      startCompileJob(job);
      continue;
    }
    const copy = job.bytes instanceof Uint8Array ? job.bytes : new Uint8Array(job.bytes);
    const prev = byKey.get(job.key);
    if (prev && bytesEqual(prev.copy, copy)) {
      prev.jobs.push(job);
      prev.hot = prev.hot || !!job.hot;
      prev.isHi = prev.isHi || !!job.isHi;
      continue;
    }
    const u = { key: job.key, copy, jobs: [job], hot: !!job.hot, isHi: !!job.isHi };
    unique.push(u);
    byKey.set(job.key, u);
    batchBytes += copy.byteLength;
  }

  if (unique.length === 0) return;
  if (unique.length === 1) {
    for (const job of unique[0].jobs) startCompileJob(job);
    return;
  }

  let res = null;
  try {
    res = mergeWasmModules(unique.map((u) => toWasm(u.copy)), pretierable(jobs.some((job) => job.isHi)));
  } catch {
    // Each region alone then, and only the damaged one is refused.
  }
  if (!res) {
    for (const u of unique) for (const job of u.jobs) startCompileJob(job);
    return;
  }

  // Fallback standalone compile for any non-mergeable item.
  for (const idx of res.skipped) {
    for (const job of unique[idx].jobs) startCompileJob(job);
  }

  const mask = jobs.reduce((bits, job) => bits | 1 << job.cpuId, 0);
  const promise = inTime(WebAssembly.compile(coloredMerge(res, unique[res.merged[0].index].key, mask)));
  const mergedMeta = [];
  for (const { index, exportName, tiers, size } of res.merged) {
    const u = unique[index];
    let bmask = 0;
    for (const j of u.jobs) bmask |= (1 << j.cpuId);
    const entry = { bytes: u.copy, promise, exportName, bmask, tiers, size };
    rememberCompiled(u.key, entry);
    mergedMeta.push({ u, entry, exportName });
  }

  if (fg) activeHi++;
  else activeLo++;
  superBatches++;
  superMerged += mergedMeta.length;

  promise.then(
    (module) => {
      compileEnded(fg);
      const jobs = [];
      for (const { u, entry, exportName } of mergedMeta) {
        u.jobs.forEach((job, i) => {
          if (u.hot || u.isHi) persist(u.key, u.copy, job.cpuId);
          jobs.push(Object.assign(job, { entry, exportName, cached: i > 0 }));
        });
      }
      const inst = prewarmModuleOffThread(module, mergedMeta.map((m) => m.exportName));
      install(mergedMeta.map((m) => m.entry), inst, jobs, (ready) => {
        // Deliver one batched 'compiled-super' message per requesting CPU so each
        // vCPU instantiates the super-module ONCE instead of N times.
        for (const [cpuId, list] of Map.groupBy(ready, (job) => job.cpuId)) {
          const items = list.map(({ slot, gen, key, other, hot, entry, exportName, cached }) => (
            { slot, gen, key, bytes: entry.bytes, exportName, other: !!other, hot: !!hot, cached, id: entry.id, tfReady: tfReady(entry) }));
          try {
            list[0].port.postMessage({ t: 'compiled-super', module, items });
          } catch {
            refuse(list);
          }
          wakeUiCpu(cpuId, list.some((job) => job.isHi));
        }
        // Proactive cluster push for UI entries so sibling UI CPUs reuse the
        // already-compiled super-module without re-interpreting 262k instructions.
        for (const job of ready) {
          if (job.isHi && (proactiveCluster || job.other)) broadcastToCluster(job.cpuId, job.key, job.entry);
        }
      });
      pumpQueues();
    },
    () => {
      compileEnded(fg);
      // Fallback: retry each item individually if a super-module ever fails compile.
      for (const { u } of mergedMeta) {
        dropCompiled(u.key);
        for (const job of u.jobs) startCompileJob(job);
      }
      pumpQueues();
    },
  ).catch(() => refuse(mergedMeta.flatMap(({ u }) => u.jobs)));
}

/**
 * The next queued job, followed by the requests that joined it. While they wait they count as one, so
 * sibling CPUs that run the same code do not cut a batch into small super-modules.
 */
function dequeue(queue) {
  const job = queue.shift();
  if (queued.get(job.key) === job) queued.delete(job.key);
  if (fgPrio && queue === hiQueue && loQueue.length) count('fgPrioServed');
  if (queue === loQueue && job.at <= heldAt) count('bgDeferred');
  return [job, ...(job.waiters ?? [])];
}

function takeBatch(queue) {
  const out = [];
  let bytes = 0;
  for (let n = 0; queue.length && n < SUPER_BATCH_MAX; n++) {
    const nextBytes = queue[0].bytes?.byteLength || 0;
    if (out.length > 0 && bytes + nextBytes > SUPER_BATCH_BYTES) break;
    out.push(...dequeue(queue));
    bytes += nextBytes;
  }
  return out;
}

function scheduleBatchFlush(waitMs = SUPER_BATCH_WAIT_MS) {
  if (superBatchTimer) return;
  superBatchTimer = setTimeout(() => {
    superBatchTimer = null;
    pumpQueues(true);
  }, waitMs);
}

/** LAB_JIT_FG_PRIO: whether the background has to wait, because the foreground still does. */
function backgroundWaits() {
  if (!fgPrio || !bootSettled || !loQueue.length || hiQueue.length + activeHi === 0) return false;
  const now = performance.now();
  if (now - loQueue[0].at >= BG_WAIT_MS) return false;
  heldAt = now;
  return true;
}

function pumpQueues(flushSmall = false) {
  const touchBusy = !!(bootSettled && touchActiveView && Atomics.load(touchActiveView, 0) !== 0);
  const hiCap = bootSettled ? maxConcurrentHiPost : MAX_CONCURRENT_HI;
  const loCap = bootSettled ? (loTouchPause && touchBusy ? 0 : MAX_CONCURRENT_LO_POST) : MAX_CONCURRENT_LO_BOOT;
  // Each background batch then starts from the timer, so that every request which has arrived by that time overtakes it.
  const oneByOne = fgPrio && bootSettled;
  if (!superMergeEnabled) {
    while (hiQueue.length && activeHi < hiCap) {
      for (const job of dequeue(hiQueue)) startCompileJob(job);
    }
    while (loQueue.length && hiQueue.length === 0 && !backgroundWaits() && activeLo < loCap && (!bootSettled || activeHi < Math.min(4, hiCap))) {
      for (const job of dequeue(loQueue)) startCompileJob(job);
    }
    if (loTouchPause && touchBusy && loQueue.length && !loResumeTimer) {
      loResumeTimer = setTimeout(() => { loResumeTimer = null; pumpQueues(true); }, 120);
    }
    return;
  }
  const hiWaitMs = bootSettled ? postSuperWaitMs : bootSuperWaitMs;
  const loWaitMs = bootSettled ? SUPER_BATCH_WAIT_MS : bootSuperWaitMs;
  while (hiQueue.length && activeHi < hiCap) {
    // During boot (bootSuperWaitMs), when postSuperWaitMs > 0, or when superBackpressure is
    // enabled and a compile is already in flight (activeHi >= 1), coalesce bursts
    // into a single fused super-module instead of contending on WasmCodeManager.
    const bpWait = bootSettled && superBackpressure && activeHi >= 1 ? Math.max(1, hiWaitMs) : hiWaitMs;
    if (bpWait > 0 && !flushSmall && hiQueue.length < SUPER_BATCH_FLUSH_NOW) {
      scheduleBatchFlush(bpWait);
      break;
    }
    const batch = takeBatch(hiQueue);
    if (batch.length === 1) startCompileJob(batch[0]);
    else startSuperBatch(batch, true);
  }
  while (loQueue.length && hiQueue.length === 0 && !backgroundWaits() && activeLo < loCap && (!bootSettled || activeHi < Math.min(4, hiCap))) {
    if (loWaitMs > 0 && !flushSmall && (oneByOne || loQueue.length < SUPER_BATCH_FLUSH_NOW)) {
      scheduleBatchFlush(loWaitMs);
      break;
    }
    const batch = takeBatch(loQueue);
    if (batch.length === 1) startCompileJob(batch[0]);
    else startSuperBatch(batch, false);
    if (oneByOne) break;
  }
  if (loTouchPause && touchBusy && loQueue.length && !loResumeTimer) {
    loResumeTimer = setTimeout(() => { loResumeTimer = null; pumpQueues(true); }, 120);
  }
  if ((hiQueue.length || (loQueue.length && loCap > 0)) && !superBatchTimer) {
    scheduleBatchFlush(hiQueue.length ? Math.max(1, hiWaitMs) : Math.max(1, loWaitMs));
  }
}

// ---- v26 idle-time work ----
// Post-boot, UI CPUs only, and only while no touch and no compile is active: first promote fresh code to
// TurboFan, then move regions that have stayed in place into shared super-modules. A solo module starts on
// its own page, so regions one per module all enter at the same page offset and evict each other from the
// instruction caches. One task runs at a time, in steps well under a millisecond, so a compile request
// never queues behind it.
// v27 promotes in two more places: UI regions stored in OPFS, from boot on and just as patiently (tierStored),
// and with LAB_TF_BEFORE_INSTALL the ones a UI CPU waits for right now (install).
// v29 adds LAB_TF_ACTIVE_TIERUP: a gesture of several seconds would keep the code that it runs in Liftoff until it
// ends, so during one the hottest regions are promoted as well, in small slices (activeLoop).

const UI_CPUS = UI_CLUSTERS.flat();
const IDLE_POLL_MS = 50;
const MAX_TIER_QUEUE = 512;
const TIER_BURST = 1024; // zero-cpu calls per step, 0.03 to 0.15 ms in Liftoff code
// Comparisons that must agree. Next to a yardstick that the system interrupted, any code looks fast. With every
// core busy, 1 of 1,100 checks of Liftoff code passed two of them, and 1 of 700,000 passed five.
const TIER_CHECKS = 5;
const TIER_WAIT_MS = 250; // V8 took 1 ms for a typical region, and up to 82 ms with every core busy
const PROBE_REGIONS = 32;
const PACK_MIN_GAIN = 1.15; // LAB_LIVE_SUPERPACK=auto packs from this visit speed-up on
const tierQueue = []; // functions of fresh UI code
const entryOf = new WeakMap(); // function -> its region's { tiers, size, urgent, tiered, turbofan }, for tierUp
const candidates = new Set(); // regions for activeLoop, the one used last at the end
let activeEntry = null; // the one it promotes,
let activeSpent = 0; // and the milliseconds of calls in its current slice
const packs = new Set(); // { entries } of each live super-pack
const turnChannel = new MessageChannel();
const turns = []; // resolvers of the waiting turn() calls
let driver = null;
let yardstick = null;
let burning = Promise.resolve(); // urgent promotions spend their calls one after the other
let storedTiering = Promise.resolve();
let holding = 0; // installs that wait for TurboFan
let seenGen = null; // per slotView slot: the generation the last scan saw,
let seenAt = null; // and when it first saw it

const sec = (id, ...payload) => [id, payload.length, ...payload];
const WASM_HEAD = [0, 97, 115, 109, 1, 0, 0, 0];
const REGION_TYPE = [0x60, 4, 0x7e, 0x7e, 0x7e, 0x7e, 1, 0x7e]; // (x, cpu, irqp, jl) -> i64
const ENV_TABLE = [3, 101, 110, 118, 5, 116, 97, 98, 108, 101, 1, 0x70, 0, 0];
const DRIVE_BODY = [1, 1, 0x7f, // local i
  0x03, 0x40, 0x20, 2, 0x21, 3, // do { i = n;
  0x03, 0x40, 0x42, 0, 0x42, 0, 0x42, 0, 0x42, 0, //   do
  0x20, 3, 0x41, 1, 0x6b, 0x22, 3, 0x20, 1, 0x6a, 0x11, 0, 0, 0x1a, //     table[first + --i](0, 0, 0, 0);
  0x20, 3, 0x0d, 0, 0x0b, //   while (i);
  0x20, 0, 0x41, 1, 0x6b, 0x22, 0, 0x0d, 0, 0x0b, 0x0b]; // } while (--rounds);
// d(rounds, first, n). A JS loop costs twice as much per call and blurs the tier change with its own wrapper.
const DRIVER = Uint8Array.of(...WASM_HEAD, ...sec(1, 2, ...REGION_TYPE, 0x60, 3, 0x7f, 0x7f, 0x7f, 0),
  ...sec(2, 1, ...ENV_TABLE), ...sec(3, 1, 1), ...sec(7, 1, 1, 100, 0, 0), ...sec(10, 1, DRIVE_BODY.length, ...DRIVE_BODY));

/** The smallest module in kwemu's format around one function body, local declarations included. */
function regionOf(...body) {
  return Uint8Array.of(...WASM_HEAD, ...sec(1, 1, ...REGION_TYPE),
    ...sec(2, 2, 3, 101, 110, 118, 6, 109, 101, 109, 111, 114, 121, 2, 3, 0, 0x80, 0x80, 4, ...ENV_TABLE),
    ...sec(3, 1, 0), ...sec(7, 1, 1, 102, 0, 0), ...sec(10, 1, body.length, ...body));
}

/** A region that does nothing. A different n keeps V8 from sharing one compiled module. */
const probeRegion = (n) => regionOf(0, 0x20, 1, 0x50, 0x04, 0x40, 0x42, 0, 0x0f, 0x0b, 0x42, 0x80 | (n & 127), n >> 7, 0x0b);

/** f(x) = the probe chain on x | 2. Its result is returned, so TurboFan code has to run the chain as well. */
const YARDSTICK = regionOf(0, 0x20, 0, 0x42, 2, 0x84, 0xb9, ...PROBE_CHAIN, 0xbd, 0x0b);

function newDriver(size) {
  const table = new WebAssembly.Table({ initial: size, element: 'anyfunc' });
  return { table, drive: new WebAssembly.Instance(new WebAssembly.Module(DRIVER), { env: { table } }).exports.d };
}

/** Whether a compile waits, runs, or is held back. */
function compiling() {
  return activeHi + activeLo + hiQueue.length + loQueue.length + holding > 0;
}

/** Whether there is a touch, or the display moves. */
function gesture() {
  return !!(touchActiveView && (Atomics.load(touchActiveView, 0) !== 0 ||
    (touchActiveView.length > 1 && Atomics.load(touchActiveView, 1) !== 0)));
}

function busy() {
  return compiling() || gesture();
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Resolves once nothing more urgent goes on, or the worker is closed. */
async function quiet() {
  while (ports.size && busy()) await sleep(IDLE_POLL_MS);
}

/** Resolves once the event loop has handled the messages already waiting. */
function turn() {
  turnChannel.port1.onmessage ??= () => turns.shift()();
  return new Promise((resolve) => {
    turns.push(resolve);
    turnChannel.port2.postMessage(null);
  });
}

/** Whether new code gets the tail guard, which lets zero-cpu calls promote it. */
function pretierable(isHi) {
  return !!live && (live.tfBeforeInstall || ((live.pretier || live.tfActiveTierup || live.tfUiWait) && bootSettled && isHi));
}

/** Milliseconds that n zero-cpu calls of a region take. They are spent on the promotion of `target`. */
function timeCalls(fn, n, target = fn) {
  driver ??= newDriver(1);
  driver.table.set(0, fn);
  const start = performance.now();
  driver.drive(n, 0, 1);
  const ms = performance.now() - start;
  driver.table.set(0, null);
  count('turbofanPretierMs', Math.round(ms * 1000));
  if (entryOf.get(target) === activeEntry) {
    activeSpent += ms;
    count('tfActiveMs', Math.round(ms * 1000));
  }
  return ms;
}

/** The yardstick's function, in a module of its own: V8 may inline calls within one. */
function chain() {
  return yardstick ??= new WebAssembly.Instance(new WebAssembly.Module(YARDSTICK), ensureWarmEnv(false)).exports.f;
}

/**
 * Whether TurboFan code runs behind every zero-cpu call. Liftoff code also runs the probe chain that the merger
 * left in the tail. How long that takes depends on the machine and its load, so each check times it anew, in the
 * yardstick. The rest of a call says little: 4 ns with 12 locals, 13 with 18, 60 with 82, against 2 in TurboFan.
 */
async function promoted(fn, tiers) {
  chain();
  const n = Math.ceil(TIER_BURST / tiers);
  for (let i = 0; i < TIER_CHECKS; i++) {
    // Half a chain of room, and an eighth for the call into each further function.
    if (timeCalls(fn, n) * 8 >= timeCalls(yardstick, n, fn) * (tiers + 3)) return false;
    await turn();
    if (entryOf.get(fn) === activeEntry) await activeSlice();
  }
  return true;
}

/** A region's function in an instance, ready for tierUp. */
function regionFn(inst, entry) {
  const fn = inst.exports[entry.exportName];
  entryOf.set(fn, entry);
  return fn;
}

/** Resolves once activeLoop may go on: no compile is wanted, and tfActiveBudgetMs of calls are followed by a pause. */
async function activeSlice() {
  for (let yielded = false; ports.size;) {
    if (compiling()) {
      if (!yielded) count('tfActivePreempted');
      yielded = true;
    } else if (activeSpent < live.tfActiveBudgetMs) {
      return;
    }
    await sleep(live.tfActivePaceMs);
    activeSpent = 0;
  }
}

/** What a promotion that is not urgent waits for before each step. */
function clearance(entry) {
  return entry === activeEntry ? activeSlice() : quiet();
}

/**
 * Call a region with cpu = 0, which only returns, until V8 replaces its Liftoff code with TurboFan code. The new
 * code belongs to the module, so every CPU that has installed the region runs it from then on. V8 compiles on
 * another thread. Waiting for each result keeps that to one job at a time, so a touch never starts with a queue
 * of them still running. For an `urgent` region this waits for nothing. Its caller sets the limit.
 * Resolves to whether V8 did it. frame-trace.mjs wraps this function, and passes on nothing but fn.
 */
async function tierUp(fn) {
  const entry = entryOf.get(fn);
  const { tiers, size } = entry;
  const burn = async () => {
    if (!entry.urgent) await clearance(entry);
    if (await promoted(fn, tiers)) return true; // the guest's own calls did it
    // V8 charges a call with the machine code before its return: live.calls is what 1 KiB of wasm needs. Even the
    // smallest region costs as much as one of 300 bytes, because of the probe chain.
    const enough = live.calls * 1024 / Math.max(size, 300);
    const n = Math.ceil(TIER_BURST / tiers);
    let bursts = 1; // that check
    let best = Infinity; // time counts at the best speed seen: a burst the system interrupted must not use up the budget
    do {
      if (!entry.urgent) await clearance(entry);
      best = Math.min(best, timeCalls(fn, n));
      bursts++;
      await turn();
    } while (bursts * n < enough && bursts * best < live.budgetMs * tiers); // a call runs that many functions
    return false;
  };
  let done = await (entry.urgent ? (burning = burning.then(burn, burn)) : burn());
  for (let waited = 0; !done && waited < TIER_WAIT_MS;) {
    const wait = Math.max(1, waited / 4);
    await sleep(wait);
    waited += wait;
    if (!entry.urgent) await clearance(entry);
    done = await promoted(fn, tiers);
    if (done) count('turbofanPretiered');
    if (done && entry === activeEntry && !entry.turbofan) count('tfActivePromoted');
  }
  entry.tiered = true; // no use in trying again
  entry.turbofan ||= done;
  return done;
}

/** Promote a region right away. Resolves when that is done, or has failed. */
function promoteNow(entry, inst) {
  return entry.tiering ??= (async () => {
    entry.urgent = true;
    try {
      await tierUp(regionFn(inst ?? warmInstance(entry.module), entry));
    } catch {
      entry.tiered = true; // It stays in Liftoff code.
    }
  })();
}

// ---- LAB_TF_UI_WAIT ----
// A UI CPU that gets Liftoff code runs a region slower than its interpreter does, until V8 has optimized it. So after
// boot such a CPU keeps interpreting for up to tfUiCapMs more, while zero-cpu calls here make V8 optimize the region.
// Unlike LAB_TF_BEFORE_INSTALL this has a fixed price: tfUiCalls for a region, and tfUiSliceMs of them at a time.

const UI_BURST = 128; // calls between two looks at the clock: 10 us or more in Liftoff code, below 1 in TurboFan code
const UI_WARMUP = 32; // calls before a look that follows a pause: with cold caches even TurboFan code is slow at first
const UI_DROP = 2.5;
const uiWarming = []; // { entry, fn, start, calls, hits, burnt, next, resolve } of each region that is waited for
let warming = false; // whether warmLoop runs
let chainEach = Infinity; // the least time that a call can take in Liftoff code, which runs the probe chain

/** Resolves once V8 has optimized the region, or it is no use to wait any longer. `entry.uiWarm` is null from then on. */
function warmForUi(entry, inst) {
  return entry.uiWarm ??= new Promise((resolve) => {
    const start = performance.now();
    uiWarming.push({ entry, fn: regionFn(inst, entry), start, calls: 0, hits: 0, burnt: 0, next: 0, resolve });
    if (!warming) void warmLoop();
  });
}

/** Time the yardstick, and return the milliseconds that took. */
function timeChain() {
  const ms = timeCalls(chain(), TIER_BURST);
  chainEach = Math.min(chainEach, ms / TIER_BURST);
  return ms;
}

/** One region's calls in one turn, for sliceMs at most. Returns why its wait is over, if it is. */
function warmStep(region, sliceMs) {
  const { entry, fn, start } = region;
  const { tfUiCapMs, tfUiCalls } = live;
  // V8 optimizes on another thread and tells nobody. The last quarter of the calls is there to find out.
  const burn = tfUiCalls * 0.75;
  let spent = 0;
  do {
    if (performance.now() - start >= tfUiCapMs) return 'capped';
    const warmup = region.burnt && !region.hits ? UI_WARMUP : 0;
    // A shorter burst would say nothing: the clock of a browser moves in steps of 5 us.
    if (entry.tiered || region.calls + warmup + UI_BURST > tfUiCalls) return 'done';
    if (warmup) spent += timeCalls(fn, warmup);
    const ms = timeCalls(fn, UI_BURST);
    region.calls += warmup + UI_BURST;
    spent += ms;
    if (ms / UI_BURST * UI_DROP > chainEach) {
      region.hits = 0;
    } else if (++region.hits === 1) {
      spent += timeChain(); // on a core that was slow or shared the last time, any code looks fast now
    } else {
      entry.tiered = entry.turbofan = true;
      count('tfUiPromoted');
      return 'done';
    }
  } while ((region.hits || region.calls < burn) && spent < sliceMs);
  if (region.calls >= burn) {
    const now = performance.now();
    region.burnt ||= now;
    region.next = Math.min(now + Math.max(1, now - region.burnt), start + tfUiCapMs); // 1, 2, 4, 8 ms after the burst
  }
  return '';
}

/** Serve one region after the other, and let compiles and requests in between. */
async function warmLoop() {
  warming = true;
  try {
    await turn();
    if (chainEach === Infinity) timeChain();
    while (uiWarming.length) {
      let sliceEnd = performance.now() + live.tfUiSliceMs;
      for (const region of [...uiWarming]) {
        if (performance.now() < region.next) continue;
        let over = 'done';
        try {
          over = warmStep(region, sliceEnd - performance.now());
        } catch {
          region.entry.tiered = true; // It stays in Liftoff code.
        }
        if (over) {
          uiWarming.splice(uiWarming.indexOf(region), 1);
          region.entry.uiWarm = null;
          region.resolve(over);
        }
        if (performance.now() < sliceEnd) {
          await turn();
        } else {
          await sleep(0); // unlike turn(), this lets timers and every other port go first
          sliceEnd = performance.now() + live.tfUiSliceMs;
        }
      }
      if (uiWarming.length) await sleep(1);
    }
  } finally {
    warming = false;
  }
}

const HELD = ['tfHeld', 'tfHeldCapped', 'tfHeldMs'];
const UI_HELD = ['tfUiWaited', 'tfUiCapped', 'tfUiWaitMs'];

/** Deliver once `ready` resolves, or after capMs. */
async function hold(ready, capMs, jobs, deliver, [held, capped, heldMs] = HELD) {
  if (capMs > 0) {
    const start = performance.now();
    let timer;
    holding++;
    const cap = new Promise((resolve) => { timer = setTimeout(resolve, capMs, 'capped'); });
    if (await Promise.race([ready, cap]) === 'capped') count(capped, jobs.length);
    clearTimeout(timer);
    holding--;
    count(held, jobs.length);
    count(heldMs, Math.round((performance.now() - start) * 1000) * jobs.length);
  }
  deliver(jobs);
}

/**
 * Hand compiled regions to the CPUs that asked for them. With LAB_TF_BEFORE_INSTALL a UI CPU gets them after boot
 * once they run in TurboFan. When its cap is up first, it gets the Liftoff code, and V8 replaces that in place.
 * Waiting costs a CPU nothing while its slot keeps the code that the region had before (job.keep). A region that
 * is new to it is interpreted meanwhile, hence the separate cap.
 * With LAB_TF_UI_WAIT only a UI CPU waits, and only for code that was compiled just now: `inst` runs it.
 */
function install(entries, inst, jobs, deliver) {
  const cold = bootSettled && jobs.some((job) => job.isHi) ? entries.filter((e) => e.tiers && !e.tiered) : [];
  if (!live?.tfBeforeInstall || !cold.length) {
    if (live?.pretier && inst) for (const entry of cold) {
      if (tierQueue.length < MAX_TIER_QUEUE) tierQueue.push(regionFn(inst, entry));
    }
    const fresh = live?.tfUiWait ? cold.filter((e) => e.uiWarm || (inst && e.uiWarm === undefined)) : [];
    if (fresh.length) {
      const others = jobs.filter((job) => !job.isHi);
      if (others.length) deliver(others);
      const ready = Promise.all(fresh.map((entry) => warmForUi(entry, inst))).then((ends) => ends.find((why) => why === 'capped'), () => {});
      void hold(ready, live.tfUiCapMs, jobs.filter((job) => job.isHi), deliver, UI_HELD);
      return;
    }
    deliver(jobs);
    return;
  }
  const ready = Promise.all(cold.map((entry) => promoteNow(entry, inst)));
  const capMs = (job) => (!job.isHi ? 0 : job.keep ? live.tfInstallCapMs : live.tfFreshCapMs);
  for (const [ms, group] of Map.groupBy(jobs, capMs)) void hold(ready, ms, group, deliver);
}

/** LAB_LIVE_SUPERPACK=auto: time visits to the same regions, one per module and 16 per module. */
function probePacking() {
  const visitor = (per) => {
    const { table, drive } = newDriver(PROBE_REGIONS);
    for (let i = 0; i < PROBE_REGIONS; i += per) {
      const raw = Array.from({ length: per }, (_, j) => probeRegion(per * PROBE_REGIONS + i + j));
      // Without the tail guard: its probe chain would hide the difference.
      const { bytes, merged } = mergeWasmModules(raw) ?? { bytes: raw[0], merged: [{ exportName: 'f' }] };
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes), ensureWarmEnv(false));
      merged.forEach((m, j) => table.set(i + j, exports[m.exportName]));
    }
    drive(1, 0, PROBE_REGIONS);
    return () => {
      const start = performance.now();
      drive(128, 0, PROBE_REGIONS);
      return (performance.now() - start) * 1e6 / (128 * PROBE_REGIONS);
    };
  };
  const solo = visitor(1);
  const packed = visitor(16);
  let soloNs = Infinity;
  let packedNs = Infinity;
  for (let i = 0; i < 8; i++) {
    soloNs = Math.min(soloNs, solo());
    packedNs = Math.min(packedNs, packed());
  }
  count('packProbeSoloNs', Math.round(soloNs * 1000));
  count('packProbePackedNs', Math.round(packedNs * 1000));
}

function packingPays() {
  if (live.pack !== 'auto') return true;
  const read = (name) => Atomics.load(counters, jitCounters.indexOf(name));
  return read('packProbeSoloNs') > read('packProbePackedNs') * PACK_MIN_GAIN;
}

/** Where this shard's regions run now: entry -> [{ cpuId, slot, gen, stable }]. */
async function scanSlots() {
  const now = performance.now();
  const where = new Map();
  for (const cpuId of UI_CPUS) {
    if (!ports.has(cpuId)) continue;
    await turn();
    for (let i = cpuId * liveSlots, end = i + liveSlots; i < end; i++) {
      const gen = Atomics.load(slotView, i * 3);
      if (gen !== seenGen[i]) {
        seenGen[i] = gen;
        seenAt[i] = now;
      }
      const entry = gen && byId.get(slotView[i * 3 + 2]);
      if (!entry) continue;
      if (!where.has(entry)) where.set(entry, []);
      where.get(entry).push({ cpuId, slot: slotView[i * 3 + 1], gen, stable: now - seenAt[i] >= live.stableMs });
    }
  }
  return where;
}

/** The next packN solo regions that one UI cluster has kept in place for stableMs, or null. */
async function nextPack() {
  const where = await scanSlots();
  for (const pack of packs) {
    const alive = pack.entries.filter((e) => where.has(e)).length;
    if (alive * 2 >= pack.entries.length) continue;
    packs.delete(pack);
    for (const e of pack.entries) e.solo = true;
    if (alive) count('livePackRepacks');
  }
  const size = live.packN >= 32 ? 32 : 16;
  for (const cluster of UI_CLUSTERS) {
    const ready = [];
    for (const [entry, at] of where) {
      if (!entry.solo || (live.packPostBootOnly && !entry.postBoot) || !at.some((p) => p.stable && cluster.includes(p.cpuId))) continue;
      if (ready.push(entry) === size) return ready;
    }
  }
  return null;
}

async function buildPack(entries) {
  for (const e of entries) e.solo = false; // packed below, or not mergeable: either way not offered again
  await quiet();
  let wasmList;
  try {
    wasmList = entries.map((e) => toWasm(e.bytes));
  } catch {
    return;
  }
  const steps = mergeSteps(wasmList, true);
  let step;
  while (!(step = steps.next()).done) {
    if (busy()) await sleep(IDLE_POLL_MS);
    else await turn();
  }
  if (!step.value) return;
  await quiet();
  const { bytes, merged } = step.value;
  const module = await WebAssembly.compile(bytes);
  const inst = warmInstance(module);
  if (!inst) return;
  for (const m of merged) {
    if (!m.zeroSafe) continue;
    await quiet();
    const fn = regionFn(inst, m);
    fn(0n, 0n, 0n, 0n); // Liftoff compiles a function at its first call
    // Promote post-boot/re-used UI regions to TurboFan without burning V8's
    // compiler pool on dead boot-only init code.
    const wantTier = live.pretier && m.tiers && (entries[m.index]?.postBoot || live.pretierBoot);
    if (wantTier) {
      await tierUp(fn);
      if (live.tierPaceMs > 0) await sleep(live.tierPaceMs);
    } else {
      await turn();
    }
  }
  await quiet();

  const pack = { entries: merged.map((m) => entries[m.index]) };
  const promise = Promise.resolve(module);
  merged.forEach(({ exportName, tiers, size, tiered, turbofan }, i) => {
    Object.assign(pack.entries[i], { promise, module, exportName, tiers, size, tiered, turbofan, tiering: null, urgent: false });
  });
  packs.add(pack);
  count('livePacksBuilt');
  count('livePackRegions', merged.length);
  const where = await scanSlots();
  for (const cpuId of UI_CPUS) {
    const port = ports.get(cpuId);
    const held = pack.entries.filter((e) => e.bmask & (1 << cpuId)); // regions this CPU was ever sent
    if (!port || !held.length) continue;
    const items = held.flatMap((e) => (where.get(e) ?? []).filter((p) => p.cpuId === cpuId)
      .map((p) => ({ slot: p.slot, gen: p.gen, key: e.key, exportName: e.exportName })));
    port.postMessage({ t: 'liveSuperSwap', module, items, regions: held.map((e) => ({ key: e.key, id: e.id, exportName: e.exportName })) });
    if (items.length) wakeUiCpu(cpuId, true);
  }
}

async function tierNext() {
  const fn = tierQueue.pop();
  if (!entryOf.get(fn).tiered) await tierUp(fn);
}

async function idleLoop() {
  const packing = !!slotView && packingPays();
  const graceMs = Math.max(0, Number(live?.postBootGraceMs || 0));
  const quietMs = Math.max(0, Number(live?.quietMs || 0));
  const tierPaceMs = Math.max(0, Number(live?.tierPaceMs || 0));
  const packPaceMs = Math.max(0, Number(live?.packPaceMs || 0));
  if (graceMs > 0) await sleep(graceMs + shardId * 250);
  let scanAt = 0;
  let idleSince = 0;
  let tierBurst = 0;
  while (ports.size) {
    try {
      if (busy()) {
        idleSince = 0;
        tierBurst = 0;
        await sleep(IDLE_POLL_MS);
      } else {
        const now = performance.now();
        if (!idleSince) idleSince = now;
        if (quietMs > 0 && now - idleSince < quietMs) {
          await sleep(IDLE_POLL_MS);
        } else if (tierQueue.length && (tierBurst < 4 || !packing || now < scanAt)) {
          await tierNext();
          tierBurst++;
          if (tierPaceMs > 0) await sleep(tierPaceMs);
        } else if (packing && now >= scanAt) {
          tierBurst = 0;
          const entries = await nextPack();
          if (entries) {
            await buildPack(entries);
            if (packPaceMs > 0) await sleep(packPaceMs);
          } else {
            scanAt = performance.now() + Math.max(IDLE_POLL_MS, live.stableMs / 3);
          }
        } else if (tierQueue.length) {
          await tierNext();
          if (tierPaceMs > 0) await sleep(tierPaceMs);
        } else {
          await sleep(IDLE_POLL_MS);
        }
      }
    } catch (e) {
      console.log(`[jit-worker s${shardId}] idle work failed: ${e?.message ?? e}`);
      await sleep(IDLE_POLL_MS);
    }
  }
}

/** For activeLoop: a UI CPU asked for a region after boot, or ran it from its own cache. */
function noteUse(key, cpuId, uses) {
  const entry = bootSettled && 1 << cpuId & UI_MASK && compiled.get(key);
  if (!entry) return;
  entry.uses += uses;
  if (!entry.tiers || entry.tiered) return;
  candidates.delete(entry);
  candidates.add(entry);
  if (candidates.size > MAX_TIER_QUEUE) candidates.delete(candidates.values().next().value);
}

/** Take the candidate with the most uses, on the most UI CPUs, for each byte that V8 has to compile. */
function hottest() {
  let best = null;
  let most = 0;
  for (const entry of candidates) {
    if (entry.tiered || entry.tiering) {
      candidates.delete(entry);
      continue;
    }
    const cpus = UI_CPUS.filter((id) => entry.bmask & 1 << id).length;
    const heat = entry.uses * cpus / (1024 + entry.bytes.byteLength);
    if (heat >= most) [best, most] = [entry, heat];
  }
  candidates.delete(best);
  return best;
}

/** LAB_TF_ACTIVE_TIERUP: promote one region at a time during a gesture. Installs never wait for it. */
async function activeLoop() {
  while (ports.size) {
    if (!gesture() || !candidates.size) {
      await sleep(IDLE_POLL_MS);
      continue;
    }
    await activeSlice();
    const entry = gesture() && hottest();
    if (!entry) continue;
    activeEntry = entry;
    try {
      const i = tierQueue.findIndex((fn) => entryOf.get(fn) === entry);
      await tierUp(i < 0 ? regionFn(warmInstance(entry.module), entry) : tierQueue.splice(i, 1)[0]);
    } catch {
      entry.tiered = true; // It stays in Liftoff code.
    }
    activeEntry = null;
    await sleep(live.tfActivePaceMs);
    activeSpent = 0;
  }
}

function startIdleWork() {
  if (live?.pretier || slotView) void idleLoop();
  if (live?.tfActiveTierup) void activeLoop();
}

/** Read a log: [{ rec, bytes }]. It ends at the first damaged record. */
function readLog(log) {
  const size = log.handle.getSize();
  const buf = new Uint8Array(size > log.maxBytes ? 0 : size);
  const got = log.handle.read(buf, { at: 0 });
  const dv = new DataView(buf.buffer);
  const out = [];
  let pos = 0;
  while (pos + RECORD_HDR <= got && log.count < log.maxEntries) {
    const [magic, keyHi, keyLo, rawLen, flags, compLen, mask] = Array.from({ length: 7 }, (_, i) => dv.getUint32(pos + i * 4, true));
    const next = pos + RECORD_HDR + compLen;
    if (magic !== RECORD_MAGIC || rawLen < 64 || rawLen > 65536 || next > got || !mask || mask > 0xffff) break;
    const payload = buf.subarray(pos + RECORD_HDR, next);
    let bytes;
    try {
      bytes = flags & FLAG_LZ4 ? lz4Decompress(payload, rawLen) : payload.slice();
    } catch {
      break;
    }
    if (bytes.byteLength !== rawLen) break;
    const key = (BigInt(keyHi) << 32n) | BigInt(keyLo);
    if (!saved.has(key)) {
      const rec = { key, bytes: null, mask, uses: 0, log, at: pos, queued: false };
      saved.set(key, rec);
      out.push({ rec, bytes });
    }
    log.count++;
    pos = next;
  }
  if (pos < size) log.handle.truncate(pos);
  log.end = pos;
  return out;
}

function readText(handle) {
  const bytes = new Uint8Array(handle.getSize());
  handle.read(bytes, { at: 0 });
  return new TextDecoder().decode(bytes);
}

function writeText(handle, text) {
  handle.truncate(0);
  handle.write(enc.encode(text), { at: 0 });
}

/**
 * LAB_OPFS_JIT_PROFILE: the UI regions with the most uses, as [key, CPU mask, uses]. It only sets the order in
 * which the next start prepares stored regions. A key is a hash of position-independent code. No address of the
 * guest or the host is in here.
 */
function saveProfile() {
  if (!profileDirty) return;
  profileDirty = false;
  const rows = [...saved.values()].filter((rec) => rec.uses > 0).sort((a, b) => b.uses - a.uses).slice(0, PROFILE_MAX)
    .map(({ key, mask, uses }) => [key.toString(16).padStart(16, '0'), mask & UI_MASK, uses]);
  writeText(profileHandle, `${identity}\n${JSON.stringify(rows)}`);
}

/** Take the uses over, or nothing at all if any part of the file is not what saveProfile writes for this build. */
function readProfile() {
  let rows = null;
  try {
    const [head, body] = readText(profileHandle).split('\n');
    if (head === identity) rows = JSON.parse(body);
  } catch {}
  const positive = (n) => Number.isInteger(n) && n > 0;
  if (!Array.isArray(rows) || rows.length > PROFILE_MAX || !rows.every((row) => Array.isArray(row) && row.length === 3 &&
    /^[0-9a-f]{16}$/.test(row[0]) && positive(row[1]) && !(row[1] & ~UI_MASK) && positive(row[2]))) return;
  for (const [key, mask, uses] of rows) {
    const rec = saved.get(BigInt(`0x${key}`));
    if (rec) Object.assign(rec, { mask: rec.mask | mask, uses });
  }
}

/** Stored regions in the order to prepare them: post-boot UI log first, then UI CPUs, most used first, each slice from a single cluster. */
function prewarmSlices(loaded) {
  const slices = [];
  const lanes = [...UI_CLUSTERS.map(() => []), []];
  const rank = ({ rec }) => (rec.log === uiLog ? 2 : (rec.mask & UI_MASK) !== 0 ? 1 : 0);
  const ordered = [...loaded].sort((a, b) => rank(b) - rank(a) || b.rec.uses - a.rec.uses);
  for (const item of ordered) {
    const cluster = (item.rec.mask & UI_MASK) !== 0
      ? UI_CLUSTERS.findIndex((cpus) => cpus.some((id) => item.rec.mask & (1 << id)))
      : -1;
    const lane = lanes.at(cluster); // the last one is for background CPUs
    if (!lane.length) slices.push(lane);
    if (lane.push(item) === PREWARM_BATCH) lanes[lanes.indexOf(lane)] = [];
  }
  return slices;
}

/** Compile stored regions, as one super-module where they merge. */
async function compileStored(slice, guard) {
  const raws = slice.map(({ bytes }) => {
    try { return toWasm(bytes); } catch { return null; }
  });
  const made = [];
  const add = ({ rec, bytes }, module, info) => {
    const entry = { bytes, promise: Promise.resolve(module), module, bmask: 0, rec, ...info };
    rec.unused = true;
    rememberCompiled(rec.key, entry);
    made.push(entry);
  };
  const res = superMergeEnabled ? mergeWasmModules(raws, guard) : null;
  const mask = slice.reduce((bits, { rec }) => bits | rec.mask, 0);
  let alone = [...raws.keys()];
  if (res) {
    try {
      const module = await WebAssembly.compile(coloredMerge(res, slice[res.merged[0].index].rec.key, mask));
      for (const { index, exportName, tiers, size } of res.merged) add(slice[index], module, { exportName, tiers, size });
      alone = res.skipped;
    } catch {
      // Each region alone then.
    }
  }
  await Promise.all(alone.map(async (i) => {
    if (!raws[i]) return;
    const info = { exportName: 'f' };
    try {
      add(slice[i], await compileAlone(raws[i], slice[i].rec.key, slice[i].rec.mask, info, guard), info);
    } catch {
      // No valid code any more: leave it out.
    }
  }));
  return made;
}

/** Promote stored UI regions in place, one at a time, while nothing more urgent goes on. */
async function tierStored(fns) {
  for (const fn of fns) {
    if (!ports.size) return;
    const entry = entryOf.get(fn);
    if (!entry.tiers || entry.tiered) continue;
    await tierUp(fn);
    await sleep(live.tierPaceMs || 0);
  }
}

function closeOpfs() {
  opfsOn = false;
  for (const handle of [uiLog.handle, bootLog.handle, profileHandle]) {
    try { handle?.close(); } catch {}
  }
  uiLog.handle = bootLog.handle = profileHandle = null;
}

const isWasmMagic = (b) => b && b.byteLength >= 4 && b[0] === 0x00 && b[1] === 0x61 && b[2] === 0x73 && b[3] === 0x6d;
const isDescMagic = (b) => b && b.byteLength >= 48 && b[0] === 0x4b && b[1] === 0x4a && b[2] === 0x52 && b[3] === 0x32;

/** Check whether existing OPFS logs contain at least one valid record and all peeked records are KJR2 descriptors. */
function peekLogsAreDescriptors(logs) {
  let seen = 0;
  for (const log of logs) {
    const size = log.handle.getSize();
    if (!size) continue;
    if (size > log.maxBytes) return false;
    const buf = new Uint8Array(size);
    const got = log.handle.read(buf, { at: 0 });
    const dv = new DataView(buf.buffer);
    let pos = 0;
    while (pos + RECORD_HDR <= got && seen < log.maxEntries) {
      const [magic, , , rawLen, flags, compLen, mask] = Array.from({ length: 7 }, (_, i) => dv.getUint32(pos + i * 4, true));
      const next = pos + RECORD_HDR + compLen;
      if (magic !== RECORD_MAGIC || rawLen < 64 || rawLen > 65536 || next > got || !mask || mask > 0xffff) break;
      const payload = buf.subarray(pos + RECORD_HDR, next);
      let bytes;
      try {
        bytes = flags & FLAG_LZ4 ? lz4Decompress(payload, rawLen) : payload;
      } catch {
        break;
      }
      if (bytes.byteLength !== rawLen) break;
      if (isWasmMagic(bytes) || !isDescMagic(bytes)) return false;
      seen++;
      pos = next;
    }
  }
  return seen > 0;
}

async function initOpfsPrewarm(engineDigest, maxBytes, withProfile) {
  if (!engineDigest || !globalThis.navigator?.storage?.getDirectory) return;
  const share = (total, least) => Math.max(least, Math.ceil(total / shardCount));
  Object.assign(bootLog, { maxBytes: share(maxBytes || MAX_OPFS_BYTES, 512 * 1024), maxEntries: share(MAX_OPFS_ENTRIES, 256) });
  Object.assign(uiLog, { maxBytes: share(MAX_UI_OPFS_BYTES, 512 * 1024), maxEntries: share(MAX_UI_OPFS_ENTRIES, 256) });
  let loaded = [];
  let migrated = false;
  try {
    const root = await navigator.storage.getDirectory();
    const [dir] = await Promise.all([root.getDirectoryHandle(DIR_NAME, { create: true }), ensureEmitter(), ensureLz4()]);
    // Without its emitter this session cannot use stored regions. Leave them to the next one.
    if (offvcpuEmit && !emitter) return;
    const kind = offvcpuEmit ? 'desc-v1' : 'wasm';
    identity = JSON.stringify({ version: FORMAT_VERSION, engineDigest, stamp: emitter?.stamp ?? 0, shard: shardId, kind });
    const open = async (name) => (await dir.getFileHandle(name, { create: true })).createSyncAccessHandle();
    bootLog.handle = await open(`cache-s${shardId}.bin`);
    uiLog.handle = await open(`ui-cache-s${shardId}.bin`);
    if (withProfile) profileHandle = await open(`profile-s${shardId}.json`);
    const meta = await open(`meta-s${shardId}.json`);
    try {
      const prevText = readText(meta);
      if (prevText === identity) {
        // The UI log first, so that SpringBoard/Control Center/Settings/Maps/Safari blocks prewarm first.
        loaded = [...readLog(uiLog), ...readLog(bootLog)];
        if (withProfile) readProfile();
      } else {
        let oldMeta = null;
        try { oldMeta = prevText ? JSON.parse(prevText) : null; } catch {}
        // KJR2 descriptors carry engine-specific indirect table indices (Header.calls[0..5])
        // and the emitter's source stamp (Header.stamp), so in-place descriptor migration is
        // only sound when both engineDigest and emitter stamp match (e.g. metadata schema
        // upgrades like adding `kind:'desc-v1'` or host/ikernel/Metal updates on the same
        // engine build). When the engine or emitter changes (e.g. v30 -> v31), truncate cleanly
        // so dead descriptors never pollute the 32 MiB OPFS cache.
        const sameAbi = !!(
          oldMeta &&
          typeof oldMeta === 'object' &&
          oldMeta.version === FORMAT_VERSION &&
          oldMeta.shard === shardId &&
          oldMeta.engineDigest === engineDigest &&
          oldMeta.stamp === (emitter?.stamp ?? 0)
        );
        const canMigrate = !!(
          seedMigrate &&
          offvcpuEmit &&
          sameAbi &&
          (oldMeta.kind === 'desc-v1' || (!oldMeta.kind && peekLogsAreDescriptors([uiLog, bootLog])))
        );
        if (canMigrate) {
          const candidates = [...readLog(uiLog), ...readLog(bootLog)].filter(({ rec, bytes }) => {
            if (isWasmMagic(bytes)) {
              saved.delete(rec.key);
              return false;
            }
            return true;
          });
          let probeOk = false;
          for (const { bytes } of candidates) {
            try { toWasm(bytes); probeOk = true; break; } catch {}
          }
          if (probeOk) {
            migrated = true;
            loaded = candidates;
            writeText(meta, identity);
            meta.flush();
          } else {
            saved.clear();
            for (const { handle } of [uiLog, bootLog]) {
              handle.truncate(0);
              handle.flush();
            }
            writeText(meta, identity);
            meta.flush();
          }
        } else {
          for (const { handle } of [uiLog, bootLog]) {
            handle.truncate(0);
            handle.flush();
          }
          writeText(meta, identity); // last, so that a reset which gets interrupted is done again
          meta.flush();
        }
      }
    } finally {
      meta.close();
    }
    if (!ports.size) throw Error('Closed meanwhile');
    opfsOn = true;
  } catch {
    closeOpfs();
    return;
  }

  // Compile saved hot modules asynchronously in fused super-module batches (32x fewer
  // WebAssembly.compile() calls & V8 WasmCodeManager locks on warm repeat boot!) and
  // deliver directly to CPU 0 and every attached secondary CPU off CPU 0.
  // Cap eager TurboFan pre-promotion to the hottest 512 UI regions per shard (2,048 total
  // across 4 shards, prioritizing post-boot uiLog) so warm OPFS sessions never burn 15s of
  // TurboFan compilation promoting one-time boot code during interactive UI gestures.
  const MAX_STORED_TIER = 512;
  let storedTiered = 0;
  const hasUiLog = loaded.some(({ rec }) => rec.log === uiLog);
  const slices = prewarmSlices(loaded);
  for (const { rec } of loaded) rec.uses >>= 1; // code that is not used any more loses its place over time
  for (const slice of slices) {
    const ui = (slice[0].rec.mask & UI_MASK) !== 0;
    const wantTier = ui && !!live?.pretier && storedTiered < MAX_STORED_TIER && (!hasUiLog || slice[0].rec.log === uiLog);
    const entries = await compileStored(slice.filter(({ rec }) => !compiled.has(rec.key)), pretierable(false) || wantTier || (ui && !!live?.tfActiveTierup));
    count('opfsLoadedUnique', entries.length);
    if (migrated && entries.length) count('opfsMigrated', entries.length);
    const fns = [];
    for (const [module, list] of Map.groupBy(entries, (entry) => entry.module)) {
      const inst = prewarmModuleOffThread(module, list.map((entry) => entry.exportName));
      if (inst && wantTier) {
        const take = list.slice(0, Math.max(0, MAX_STORED_TIER - storedTiered));
        storedTiered += take.length;
        fns.push(...take.map((entry) => regionFn(inst, entry)));
      }
    }
    prewarmedItems.push(...entries);
    for (const [cpuId, port] of ports) sendStored(cpuId, port, entries);
    if (fns.length) storedTiering = storedTiering.then(() => tierStored(fns)).catch(() => {});
    // Yield briefly between batches so urgent live async compiles get immediate priority.
    await sleep(0);
    for (let i = 0; fgPrio && hiQueue.length + activeHi > 0 && i < PREWARM_WAIT_MS; i++) await sleep(1);
  }
}

/**
 * Give a CPU those of the stored regions that it has run before. Others would push its own code out of its cache.
 * All shards together fill at most half of that, or the first and hottest regions would be gone again.
 */
function sendStored(cpuId, port, entries) {
  const bit = 1 << cpuId;
  const items = [];
  for (const e of entries) {
    if (!(e.rec.mask & bit) || e.bmask & bit) continue;
    if (sentBytes[cpuId] + e.bytes.byteLength > cacheBytes / 2 / shardCount) break;
    sentBytes[cpuId] += e.bytes.byteLength;
    e.bmask |= bit;
    items.push({ key: e.key, bytes: e.bytes, module: e.module, exportName: e.exportName, id: e.id });
  }
  if (!items.length) return;
  try { port.postMessage({ t: 'prewarm-batch', items }); } catch {}
}

function dripPrewarmToCpu(cpuId, port) {
  let idx = 0;
  const step = () => {
    if (ports.get(cpuId) !== port) return;
    sendStored(cpuId, port, prewarmedItems.slice(idx, idx += PREWARM_BATCH));
    if (idx < prewarmedItems.length) setTimeout(step, 0);
  };
  setTimeout(step, 0);
}

function handlePortMessage(cpuId, port, data) {
  if (!data) return;
  if (data.t === 'record') {
    persist(data.key, data.bytes ?? byId.get(data.id)?.bytes, cpuId, data.uses);
    return;
  }
  if (data.t !== 'compile') return;
  const { slot, gen, key, bytes, hot, other, keep } = data;
  const isHi = cpuId >= 2 && cpuId <= 11;
  const fg = fgPrio ? data.fg ?? foregroundCpu(cpuId) : isHi;
  submit({ cpuId, port, slot, gen, key, bytes, hot, other, keep, isHi, fg, at: performance.now() });
}

/**
 * LAB_BG_BOOT_SKIP_COMPILE: a daemon that starts once is over before Liftoff code pays off, so until boot has settled
 * the background CPUs go on interpreting. A refusal would tell kwemu never to compile the block again, so their
 * requests wait here. Of those for one slot only the last still counts.
 */
function holdForBoot(job) {
  const id = `${job.cpuId}:${job.slot}`;
  const old = bootHeld.get(id);
  if (old) refuse([old]);
  bootHeld.set(id, job);
  count('bgBootDeferred');
}

function submit(job) {
  const { cpuId, key, bytes, fg } = job;
  // Fast cache hit: resolve immediately without queueing behind slow compiles!
  const existing = compiled.get(key);
  if (existing && bytesEqual(existing.bytes, bytes)) {
    if (live?.dedup && !existing.module) count('dedupHits');
    answerCached(job, existing);
    return;
  }
  if (bgBootSkip && !bootSettled && cpuId >= firstBgCpu) {
    holdForBoot(job);
    return;
  }
  if (live?.dedup) {
    const twin = queued.get(key);
    if (twin && bytesEqual(twin.bytes, bytes)) {
      count('dedupHits');
      // A UI request must not wait in the background lane. It goes ahead, and the twin finds its compile.
      if (twin.fg || !fg) {
        twin.waiters.push(job);
        return;
      }
    }
    job.waiters = [];
    queued.set(key, job);
  }
  if (fg) hiQueue.push(job);
  else loQueue.push(job);
  pumpQueues();
}

function settle() {
  clearTimeout(settleTimer);
  if (bootSettled) return;
  bootSettled = true;
  if (offThreadWarm) console.log(`[jit-worker s${shardId}] off-thread Liftoff prewarm: ok=${warmOk} fail=${warmFail} mode=${warmPrefer64 ? 'wasm64' : 'wasm32'} super=${superBatches}/${superMerged}`);
  settling = true;
  scheduleWrite(250);
  startIdleWork();
  for (const job of bootHeld.values()) submit(Object.assign(job, { at: performance.now() }));
  bootHeld.clear();
}

self.onmessage = ({ data }) => {
  if (!data) return;
  if (data.t === 'init') {
    shardId = Number.isInteger(data.shard) ? data.shard : 0;
    shardCount = Math.max(1, Number(data.numShards || 1));
    if (typeof data.superMerge === 'boolean') superMergeEnabled = data.superMerge;
    if (typeof data.proactiveCluster === 'boolean') proactiveCluster = data.proactiveCluster;
    if (typeof data.offThreadWarm === 'boolean') offThreadWarm = data.offThreadWarm;
    if (Number.isFinite(data.bootSuperWaitMs) && data.bootSuperWaitMs >= 0) {
      bootSuperWaitMs = Math.min(20, Math.floor(data.bootSuperWaitMs));
    }
    if (Number.isFinite(data.postSuperWaitMs) && data.postSuperWaitMs >= 0) {
      postSuperWaitMs = Math.min(20, Math.floor(data.postSuperWaitMs));
    }
    if (Number.isFinite(data.maxConcurrentHiPost) && data.maxConcurrentHiPost >= 1) {
      maxConcurrentHiPost = Math.min(MAX_CONCURRENT_HI, Math.floor(data.maxConcurrentHiPost));
    }
    if (typeof data.loTouchPause === 'boolean') loTouchPause = data.loTouchPause;
    if (typeof data.superBackpressure === 'boolean') superBackpressure = data.superBackpressure;
    if (typeof data.eventYield === 'boolean') eventYield = data.eventYield;
    if (typeof data.offvcpuEmit === 'boolean') offvcpuEmit = data.offvcpuEmit;
    seedMigrate = data.seedMigrate !== false;
    fgPrio = !!data.fgPrio;
    opfsFgDefer = !!data.opfsFgDefer;
    bgBootSkip = !!data.bgBootSkip;
    colorMod = data.colorMod || 0;
    colorUiOnly = !!data.colorUiOnly;
    colorMaxMerge = data.colorMaxMerge || 0;
    if (data.emitterStamps instanceof SharedArrayBuffer) {
      emitterStamps = new Int32Array(data.emitterStamps);
    }
    if (offvcpuEmit) void ensureEmitter();
    if (data.touchActive instanceof SharedArrayBuffer) {
      touchActiveView = new Int32Array(data.touchActive, 0, data.touchActive.byteLength >= 8 ? 2 : 1);
    }
    live = data.live || null;
    cacheBytes = data.cacheBytes || 0;
    if (data.jitLive) {
      counters = new Int32Array(data.jitLive, 0, jitCounters.length);
      if (data.jitLive.byteLength > liveHeader) {
        slotView = new Int32Array(data.jitLive, liveHeader);
        seenGen = new Int32Array(liveCpus * liveSlots);
        seenAt = new Float64Array(liveCpus * liveSlots);
        if (live.pack === 'auto' && shardId === 0) {
          try { probePacking(); } catch { /* No result means no packing. Compiling must go on. */ }
        }
      }
    }
    if (data.port) {
      ports.set(0, data.port);
      data.port.onmessage = (ev) => handlePortMessage(0, data.port, ev.data);
    }
    if (data.opfsJit && data.engineDigest) {
      void initOpfsPrewarm(data.engineDigest, data.maxBytes, data.opfsProfile);
    }
    if (bgBootSkip || (data.opfsJit && data.engineDigest)) settleTimer = setTimeout(settle, FALLBACK_SETTLE_MS);
    return;
  }
  if (data.t === 'boot-settled') {
    settle();
    return;
  }
  if (data.t === 'flush') {
    flushWrites();
    return;
  }
  if (data.t === 'attach-ready' && data.buffer instanceof SharedArrayBuffer && Number.isFinite(data.byteOffset)) {
    jitReady = new Int32Array(data.buffer, data.byteOffset, 32);
    jitRam = new Int32Array(data.buffer);
    return;
  }
  if (data.t === 'attach' && data.port) {
    const cpuId = data.cpu;
    ports.get(cpuId)?.close();
    ports.set(cpuId, data.port);
    data.port.onmessage = (ev) => handlePortMessage(cpuId, data.port, ev.data);
    dripPrewarmToCpu(cpuId, data.port);
    return;
  }
  if (data.t === 'close') {
    if (superBatchTimer) { clearTimeout(superBatchTimer); superBatchTimer = null; }
    if (loResumeTimer) { clearTimeout(loResumeTimer); loResumeTimer = null; }
    if (writeTimer) { clearTimeout(writeTimer); writeTimer = null; }
    if (clusterFlushTimer) { clearTimeout(clusterFlushTimer); clusterFlushTimer = null; }
    for (let i = 0; i < pendingWakeTimers.length; i++) {
      if (pendingWakeTimers[i]) { clearTimeout(pendingWakeTimers[i]); pendingWakeTimers[i] = null; }
    }
    clusterPending.clear();
    flushWrites();
    closeOpfs();
    for (const p of ports.values()) p.close();
    ports.clear();
  }
};
