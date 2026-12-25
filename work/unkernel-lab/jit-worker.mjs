// SPDX-License-Identifier: AGPL-3.0-only
// Dedicated background WebAssembly JIT compiler + 2-lane UI-priority scheduler +
// direct UI-cluster broadcast + LZ4-compressed local OPFS hot JIT prewarm cache
// for Tabphone v14. Runs WebAssembly.compile() off vCPU threads, prioritizes
// UI/compositor/foreground-app CPUs (2..11) ahead of background daemons, shares
// canonical compiled modules directly across cluster siblings with zero CPU 0 hop,
// and stores hot UI + boot Wasm modules in OPFS via lz4.wasm.

import { initLz4Wasm, lz4Compress, lz4Decompress } from './lz4.mjs';
import { mergeWasmModules } from './wasm-supermerge.mjs';

const DIR_NAME = 'tabphone-v10-jit-cache';
const FORMAT_VERSION = 2;
const RECORD_MAGIC = 0x54504a32; // 'TPJ2'
const FLAG_LZ4 = 1;
const FLAG_UI = 2;
const RECORD_HDR = 24; // [magic, keyHi, keyLo, rawLen, flags, compLen]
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
const persistedKeys = new Set();
const uiPersistedKeys = new Set();
const ports = new Map(); // cpuId -> MessagePort
const prewarmedItems = []; // OPFS-prewarmed { key, bytes, module, entry } for late-attaching CPUs
const clusterPending = new Map(); // cpuId -> Array<{key, bytes, module}>
let clusterFlushTimer = null;

// 2-lane priority compile queues: UI cluster (2..11) preempts background CPUs post-boot.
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
let superBatchTimer = null;
let loResumeTimer = null;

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

function prewarmModuleOffThread(module, exportNames) {
  if (!offThreadWarm || !exportNames || !exportNames.length) return;
  let inst = null;
  try {
    inst = new WebAssembly.Instance(module, ensureWarmEnv(warmPrefer64));
  } catch {
    try {
      const alt = !warmPrefer64;
      inst = new WebAssembly.Instance(module, ensureWarmEnv(alt));
      warmPrefer64 = alt;
    } catch {
      warmFail++;
      return;
    }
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
}
let opfsHandle = null;
let opfsWritePos = 0;
let opfsMaxBytes = MAX_OPFS_BYTES;
let opfsMaxEntries = MAX_OPFS_ENTRIES;
let opfsEnabled = false;
let uiOpfsHandle = null;
let uiOpfsWritePos = 0;
let uiOpfsMaxBytes = MAX_UI_OPFS_BYTES;
let uiOpfsMaxEntries = MAX_UI_OPFS_ENTRIES;
let uiOpfsEnabled = false;
let bootSettled = false;
let jitReady = null;
let touchActiveView = null;
const lastWake = new Float64Array(32);
const pendingWakeTimers = new Array(32).fill(null);
const writeQueue = [];
const uiWriteQueue = [];
let writeTimer = null;
let settleTimer = null;
let uiUnflushed = 0;
let bootUnflushed = 0;

function rememberCompiled(key, entry) {
  if (compiled.has(key)) {
    compiled.delete(key);
    compiled.set(key, entry);
    return;
  }
  while (compiled.size >= MAX_MEM_CACHE) {
    const oldest = compiled.keys().next().value;
    compiled.delete(oldest);
  }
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

function enqueuePersist(key, bytes, isUi = false) {
  if (bytes.byteLength < 64 || bytes.byteLength > 65536) return;
  if (bootSettled && isUi) {
    if (!uiOpfsEnabled || !uiOpfsHandle || uiPersistedKeys.has(key) || uiPersistedKeys.size >= uiOpfsMaxEntries) return;
    uiPersistedKeys.add(key);
    persistedKeys.add(key);
    uiWriteQueue.push({ key, bytes, isUi: true });
    // Debounce post-boot UI persistence by 2.5s so interactive drags never contend with OPFS writes/fsync!
    if (writeTimer) clearTimeout(writeTimer);
    writeTimer = setTimeout(drainPersist, 2500);
    return;
  }
  if (!opfsEnabled || !opfsHandle || persistedKeys.has(key) || persistedKeys.size >= opfsMaxEntries) return;
  persistedKeys.add(key);
  writeQueue.push({ key, bytes, isUi: !!isUi });
  if (bootSettled && !writeTimer) {
    writeTimer = setTimeout(drainPersist, 2500);
  }
}

function writeRecordToHandle(handle, writePos, maxBytes, item) {
  const rawLen = item.bytes.byteLength;
  const comp = rawLen >= 128 ? lz4Compress(item.bytes, lz4Hash, lz4Scratch, rawLen - 16) : null;
  const payload = comp || item.bytes;
  const recLen = RECORD_HDR + payload.byteLength;
  if (writePos + recLen > maxBytes) return -1;
  try {
    const rec = new Uint8Array(recLen);
    const dv = new DataView(rec.buffer);
    dv.setUint32(0, RECORD_MAGIC, true);
    dv.setUint32(4, Number((item.key >> 32n) & 0xffffffffn), true);
    dv.setUint32(8, Number(item.key & 0xffffffffn), true);
    dv.setUint32(12, rawLen, true);
    dv.setUint32(16, (comp ? FLAG_LZ4 : 0) | (item.isUi ? FLAG_UI : 0), true);
    dv.setUint32(20, payload.byteLength, true);
    rec.set(payload, RECORD_HDR);
    const w = handle.write(rec, { at: writePos });
    return w === recLen ? writePos + recLen : -1;
  } catch {
    return -1;
  }
}

function drainPersist() {
  writeTimer = null;
  if (!uiWriteQueue.length && !writeQueue.length) return;
  if (activeHi + activeLo > 0 || hiQueue.length > 0 ||
      (touchActiveView && Atomics.load(touchActiveView, 0) !== 0)) {
    writeTimer = setTimeout(drainPersist, 1500);
    return;
  }
  if (uiOpfsEnabled && uiOpfsHandle && uiWriteQueue.length) {
    const batch = uiWriteQueue.splice(0, 16);
    for (const item of batch) {
      const next = writeRecordToHandle(uiOpfsHandle, uiOpfsWritePos, uiOpfsMaxBytes, item);
      if (next < 0) {
        uiOpfsEnabled = false;
        uiWriteQueue.length = 0;
        break;
      }
      uiOpfsWritePos = next;
      uiUnflushed++;
    }
    if (!uiWriteQueue.length && uiUnflushed >= UI_OPFS_FLUSH_MIN) {
      uiUnflushed = 0;
      try { uiOpfsHandle.flush(); } catch {}
    }
  }
  if (opfsEnabled && opfsHandle && writeQueue.length) {
    const batch = writeQueue.splice(0, 16);
    for (const item of batch) {
      const next = writeRecordToHandle(opfsHandle, opfsWritePos, opfsMaxBytes, item);
      if (next < 0) {
        opfsEnabled = false;
        writeQueue.length = 0;
        break;
      }
      opfsWritePos = next;
      bootUnflushed++;
    }
    if (!writeQueue.length && bootUnflushed >= 128) {
      bootUnflushed = 0;
      try { opfsHandle.flush(); } catch {}
    }
  }
  if (uiWriteQueue.length || writeQueue.length) {
    writeTimer = setTimeout(drainPersist, 600);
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
      target.postMessage({ t: 'prewarm-batch', items: batch });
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

function broadcastToCluster(cpuId, key, entry, module, exportName = 'f') {
  if (!ENABLE_CLUSTER_BROADCAST || !bootSettled) return;
  const sibs = clusterSiblings(cpuId);
  if (!sibs) return;
  entry.bmask = (entry.bmask || 0) | (1 << cpuId);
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
      q.push({ key, bytes: entry.bytes, module, exportName });
      queued = true;
    }
  }
  if (queued && !clusterFlushTimer) {
    clusterFlushTimer = setTimeout(flushClusterBroadcasts, 2);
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
    Atomics.store(jitReady, cpuId, 1);
  } else if (!pendingWakeTimers[cpuId]) {
    const delay = Math.max(1, Math.ceil(2.0 - elapsed));
    pendingWakeTimers[cpuId] = setTimeout(() => {
      pendingWakeTimers[cpuId] = null;
      if (jitReady && bootSettled) {
        lastWake[cpuId] = performance.now();
        Atomics.store(jitReady, cpuId, 1);
      }
    }, delay);
  }
}

function startCompileJob(job) {
  const { cpuId, port, slot, gen, key, bytes, hot, other, isHi } = job;
  let entry = compiled.get(key);
  let promise;
  let cached = false;
  let exportName = 'f';
  if (entry && bytesEqual(entry.bytes, bytes)) {
    promise = entry.promise;
    exportName = entry.exportName || 'f';
    cached = true;
    entry.bmask = (entry.bmask || 0) | (1 << cpuId);
    enqueuePersist(key, entry.bytes, isHi);
  } else {
    const copy = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    promise = WebAssembly.compile(copy);
    entry = { bytes: copy, promise, exportName: 'f', bmask: 1 << cpuId };
    rememberCompiled(key, entry);
    if (hot || isHi) enqueuePersist(key, copy, isHi);
  }
  if (isHi) activeHi++;
  else activeLo++;
  promise.then(
    (module) => {
      if (isHi) activeHi = Math.max(0, activeHi - 1);
      else activeLo = Math.max(0, activeLo - 1);
      if (!cached) prewarmModuleOffThread(module, [exportName]);
      try {
        port.postMessage({ t: 'compiled', slot, gen, key, bytes, module, exportName, other: !!other, hot: !!hot, cached });
      } catch {}
      wakeUiCpu(cpuId, isHi);
      if (isHi && (proactiveCluster || other || cached)) broadcastToCluster(cpuId, key, entry, module, exportName);
      pumpQueues();
    },
    () => {
      if (isHi) activeHi = Math.max(0, activeHi - 1);
      else activeLo = Math.max(0, activeLo - 1);
      try {
        port.postMessage({ t: 'compile-error', slot, gen, key });
      } catch {}
      pumpQueues();
    },
  );
}

function startSuperBatch(jobs, isHi) {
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

  const res = mergeWasmModules(unique.map((u) => u.copy));
  if (!res) {
    for (const u of unique) for (const job of u.jobs) startCompileJob(job);
    return;
  }

  // Fallback standalone compile for any non-mergeable item.
  for (const idx of res.skipped) {
    for (const job of unique[idx].jobs) startCompileJob(job);
  }

  const promise = WebAssembly.compile(res.bytes);
  const mergedMeta = [];
  for (const m of res.merged) {
    const u = unique[m.index];
    let bmask = 0;
    for (const j of u.jobs) bmask |= (1 << j.cpuId);
    const entry = { bytes: u.copy, promise, exportName: m.exportName, bmask };
    rememberCompiled(u.key, entry);
    if (u.hot || u.isHi) enqueuePersist(u.key, u.copy, u.isHi);
    mergedMeta.push({ u, entry, exportName: m.exportName });
  }

  if (isHi) activeHi++;
  else activeLo++;
  superBatches++;
  superMerged += mergedMeta.length;

  promise.then(
    (module) => {
      if (isHi) activeHi = Math.max(0, activeHi - 1);
      else activeLo = Math.max(0, activeLo - 1);
      prewarmModuleOffThread(module, mergedMeta.map((m) => m.exportName));

      // Deliver one batched 'compiled-super' message per requesting CPU so each
      // vCPU instantiates the super-module ONCE instead of N times.
      const byCpu = new Map();
      for (const { u, entry, exportName } of mergedMeta) {
        for (let ji = 0; ji < u.jobs.length; ji++) {
          const job = u.jobs[ji];
          let bucket = byCpu.get(job.cpuId);
          if (!bucket) {
            bucket = { port: job.port, isHi: !!job.isHi, items: [] };
            byCpu.set(job.cpuId, bucket);
          }
          bucket.isHi = bucket.isHi || !!job.isHi;
          bucket.items.push({
            slot: job.slot,
            gen: job.gen,
            key: job.key,
            bytes: u.copy,
            exportName,
            other: !!job.other,
            hot: !!job.hot,
            cached: ji > 0,
          });
        }
      }
      for (const [cid, bucket] of byCpu) {
        try {
          bucket.port.postMessage({ t: 'compiled-super', module, items: bucket.items });
        } catch {}
        wakeUiCpu(cid, bucket.isHi);
      }
      // Proactive cluster push for UI entries so sibling UI CPUs reuse the
      // already-compiled super-module without re-interpreting 262k instructions.
      for (const { u, entry, exportName } of mergedMeta) {
        if (u.isHi && (proactiveCluster || u.jobs.some((j) => j.other))) {
          broadcastToCluster(u.jobs[0].cpuId, u.key, entry, module, exportName);
        }
      }
      pumpQueues();
    },
    () => {
      if (isHi) activeHi = Math.max(0, activeHi - 1);
      else activeLo = Math.max(0, activeLo - 1);
      // Fallback: retry each item individually if a super-module ever fails compile.
      for (const { u } of mergedMeta) {
        compiled.delete(u.key);
        for (const job of u.jobs) startCompileJob(job);
      }
      pumpQueues();
    },
  );
}

function takeBatch(queue) {
  const out = [];
  let bytes = 0;
  while (queue.length && out.length < SUPER_BATCH_MAX) {
    const nextBytes = queue[0].bytes?.byteLength || 0;
    if (out.length > 0 && bytes + nextBytes > SUPER_BATCH_BYTES) break;
    out.push(queue.shift());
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

function pumpQueues(flushSmall = false) {
  const touchBusy = !!(bootSettled && touchActiveView && Atomics.load(touchActiveView, 0) !== 0);
  const hiCap = bootSettled ? maxConcurrentHiPost : MAX_CONCURRENT_HI;
  const loCap = bootSettled ? (loTouchPause && touchBusy ? 0 : MAX_CONCURRENT_LO_POST) : MAX_CONCURRENT_LO_BOOT;
  if (!superMergeEnabled) {
    while (hiQueue.length && activeHi < hiCap) {
      startCompileJob(hiQueue.shift());
    }
    while (loQueue.length && hiQueue.length === 0 && activeLo < loCap && (!bootSettled || activeHi < Math.min(4, hiCap))) {
      startCompileJob(loQueue.shift());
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
  while (loQueue.length && hiQueue.length === 0 && activeLo < loCap && (!bootSettled || activeHi < Math.min(4, hiCap))) {
    if (loWaitMs > 0 && !flushSmall && loQueue.length < SUPER_BATCH_FLUSH_NOW) {
      scheduleBatchFlush(loWaitMs);
      break;
    }
    const batch = takeBatch(loQueue);
    if (batch.length === 1) startCompileJob(batch[0]);
    else startSuperBatch(batch, false);
  }
  if (loTouchPause && touchBusy && loQueue.length && !loResumeTimer) {
    loResumeTimer = setTimeout(() => { loResumeTimer = null; pumpQueues(true); }, 120);
  }
  if ((hiQueue.length || (loQueue.length && loCap > 0)) && !superBatchTimer) {
    scheduleBatchFlush(hiQueue.length ? Math.max(1, hiWaitMs) : Math.max(1, loWaitMs));
  }
}

function readOpfsRecords(handle, maxBytes, maxEntries, seenSet, secondarySet) {
  const out = [];
  const size = handle.getSize();
  if (size <= 0 || size > maxBytes) {
    if (size > maxBytes) handle.truncate(0);
    return { records: out, writePos: 0 };
  }
  const buf = new Uint8Array(size);
  const got = handle.read(buf, { at: 0 });
  const dv = new DataView(buf.buffer, buf.byteOffset, got);
  let pos = 0;
  while (pos + RECORD_HDR <= got && out.length < maxEntries) {
    const magic = dv.getUint32(pos, true);
    const hi = BigInt(dv.getUint32(pos + 4, true));
    const lo = BigInt(dv.getUint32(pos + 8, true));
    const rawLen = dv.getUint32(pos + 12, true);
    const flags = dv.getUint32(pos + 16, true);
    const compLen = dv.getUint32(pos + 20, true);
    const recLen = RECORD_HDR + compLen;
    if (magic !== RECORD_MAGIC || rawLen < 8 || rawLen > 65536 || compLen < 4 || compLen > 65536 + 64 || pos + recLen > got) break;
    const key = (hi << 32n) | lo;
    const payload = buf.subarray(pos + RECORD_HDR, pos + recLen);
    let bytes;
    if (flags & FLAG_LZ4) {
      bytes = lz4Decompress(payload, rawLen);
    } else {
      if (compLen !== rawLen) break;
      bytes = payload.slice();
    }
    if (!seenSet.has(key)) {
      seenSet.add(key);
      if (secondarySet) secondarySet.add(key);
      out.push({ key, bytes, isUi: !!(flags & FLAG_UI) });
    }
    pos += recLen;
  }
  if (pos < got) handle.truncate(pos);
  return { records: out, writePos: pos };
}

async function initOpfsPrewarm(engineDigest, maxBytes) {
  if (!engineDigest || !globalThis.navigator?.storage?.getDirectory) return;
  opfsMaxBytes = Math.max(512 * 1024, Math.ceil((maxBytes || MAX_OPFS_BYTES) / shardCount));
  opfsMaxEntries = Math.max(256, Math.ceil(MAX_OPFS_ENTRIES / shardCount));
  uiOpfsMaxBytes = Math.max(512 * 1024, Math.ceil(MAX_UI_OPFS_BYTES / shardCount));
  uiOpfsMaxEntries = Math.max(256, Math.ceil(MAX_UI_OPFS_ENTRIES / shardCount));
  const metaName = `meta-s${shardId}.json`;
  const logName = `cache-s${shardId}.bin`;
  const uiLogName = `ui-cache-s${shardId}.bin`;
  let prewarmRecords = [];
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(DIR_NAME, { create: true });
    let match = false;
    try {
      const mh = await dir.getFileHandle(metaName, { create: false });
      const meta = JSON.parse(await (await mh.getFile()).text());
      match = meta?.version === FORMAT_VERSION && meta?.engineDigest === engineDigest && meta?.shard === shardId;
    } catch {}
    const logFile = await dir.getFileHandle(logName, { create: true });
    if (typeof logFile.createSyncAccessHandle !== 'function') return;
    opfsHandle = await logFile.createSyncAccessHandle();
    try {
      const uiFile = await dir.getFileHandle(uiLogName, { create: true });
      if (typeof uiFile.createSyncAccessHandle === 'function') {
        uiOpfsHandle = await uiFile.createSyncAccessHandle();
      }
    } catch {}
    if (!match) {
      opfsHandle.truncate(0);
      opfsHandle.flush();
      if (uiOpfsHandle) {
        uiOpfsHandle.truncate(0);
        uiOpfsHandle.flush();
      }
      const metaFile = await dir.getFileHandle(metaName, { create: true });
      const mh = await metaFile.createSyncAccessHandle();
      try {
        const bytes = enc.encode(JSON.stringify({ version: FORMAT_VERSION, engineDigest, shard: shardId }));
        mh.truncate(0);
        mh.write(bytes, { at: 0 });
        mh.flush();
      } finally {
        mh.close();
      }
      opfsWritePos = 0;
      uiOpfsWritePos = 0;
    } else {
      await ensureLz4();
      // Read dedicated post-boot UI OPFS shard FIRST so SpringBoard/Control Center/
      // Settings/Maps/Safari blocks ALWAYS prewarm at the very front of the queue!
      let postUiRecs = [];
      if (uiOpfsHandle) {
        const r = readOpfsRecords(uiOpfsHandle, uiOpfsMaxBytes, uiOpfsMaxEntries, uiPersistedKeys, persistedKeys);
        postUiRecs = r.records;
        uiOpfsWritePos = r.writePos;
      }
      const bootRes = readOpfsRecords(opfsHandle, opfsMaxBytes, opfsMaxEntries, persistedKeys, null);
      opfsWritePos = bootRes.writePos;
      const bootUiRecs = [];
      const bootOtherRecs = [];
      for (const rec of bootRes.records) {
        if (rec.isUi) bootUiRecs.push(rec);
        else bootOtherRecs.push(rec);
      }
      prewarmRecords = postUiRecs.concat(bootUiRecs, bootOtherRecs);
    }
    void ensureLz4();
    opfsEnabled = true;
    uiOpfsEnabled = !!uiOpfsHandle;
  } catch {
    try { opfsHandle?.close(); } catch {}
    try { uiOpfsHandle?.close(); } catch {}
    opfsHandle = null;
    uiOpfsHandle = null;
    opfsEnabled = false;
    uiOpfsEnabled = false;
    return;
  }

  // Compile saved hot modules asynchronously in fused super-module batches (32x fewer
  // WebAssembly.compile() calls & V8 WasmCodeManager locks on warm repeat boot!) and
  // deliver directly to CPU 0 and every attached secondary CPU off CPU 0.
  const cpu0 = ports.get(0);
  if (!cpu0 || !prewarmRecords.length) return;
  for (let i = 0; i < prewarmRecords.length; i += PREWARM_BATCH) {
    const slice = prewarmRecords.slice(i, i + PREWARM_BATCH);
    const ok = [];
    const mergedRes = superMergeEnabled && slice.length >= 2
      ? mergeWasmModules(slice.map((item) => item.bytes))
      : null;
    if (mergedRes) {
      try {
        const superMod = await WebAssembly.compile(mergedRes.bytes);
        prewarmModuleOffThread(superMod, mergedRes.merged.map((m) => m.exportName));
        const promise = Promise.resolve(superMod);
        for (const m of mergedRes.merged) {
          const item = slice[m.index];
          const entry = { bytes: item.bytes, promise, exportName: m.exportName, bmask: 0 };
          rememberCompiled(item.key, entry);
          ok.push({ key: item.key, bytes: item.bytes, module: superMod, exportName: m.exportName, entry });
        }
        if (mergedRes.skipped.length) {
          const fallback = await Promise.all(mergedRes.skipped.map(async (idx) => {
            const item = slice[idx];
            try {
              const module = await WebAssembly.compile(item.bytes);
              prewarmModuleOffThread(module, ['f']);
              const entry = { bytes: item.bytes, promise: Promise.resolve(module), exportName: 'f', bmask: 0 };
              rememberCompiled(item.key, entry);
              return { key: item.key, bytes: item.bytes, module, exportName: 'f', entry };
            } catch {
              return null;
            }
          }));
          for (const f of fallback) if (f) ok.push(f);
        }
      } catch {
        // Fallback to individual compiles if a super-module ever fails validation.
      }
    }
    if (!ok.length) {
      const results = await Promise.all(slice.map(async (item) => {
        try {
          const module = await WebAssembly.compile(item.bytes);
          prewarmModuleOffThread(module, ['f']);
          const entry = { bytes: item.bytes, promise: Promise.resolve(module), exportName: 'f', bmask: 0 };
          rememberCompiled(item.key, entry);
          return { key: item.key, bytes: item.bytes, module, exportName: 'f', entry };
        } catch {
          return null;
        }
      }));
      for (const r of results) if (r) ok.push(r);
    }
    if (ok.length) {
      for (const r of ok) {
        if (prewarmedItems.length < MAX_MEM_CACHE) prewarmedItems.push(r);
      }
      const msgItems = ok.map(({ key, bytes, module, exportName }) => ({ key, bytes, module, exportName }));
      for (const [cid, p] of ports) {
        try {
          p.postMessage({ t: 'prewarm-batch', items: msgItems });
          const bit = 1 << cid;
          for (const r of ok) r.entry.bmask |= bit;
        } catch {}
      }
    }
    // Yield briefly between batches so urgent live async compiles get immediate priority.
    await new Promise((r) => setTimeout(r, 0));
  }
}

function dripPrewarmToCpu(cpuId, port) {
  if (!prewarmedItems.length) return;
  const bit = 1 << cpuId;
  let idx = 0;
  const step = () => {
    if (ports.get(cpuId) !== port) return;
    const batch = [];
    while (idx < prewarmedItems.length && batch.length < PREWARM_BATCH) {
      const r = prewarmedItems[idx++];
      if (r.entry.bmask & bit) continue;
      r.entry.bmask |= bit;
      batch.push({ key: r.key, bytes: r.bytes, module: r.module, exportName: r.exportName || 'f' });
    }
    if (batch.length) {
      try { port.postMessage({ t: 'prewarm-batch', items: batch }); } catch { return; }
    }
    if (idx < prewarmedItems.length) setTimeout(step, 0);
  };
  setTimeout(step, 0);
}

function handlePortMessage(cpuId, port, data) {
  if (!data) return;
  if (data.t === 'record') {
    enqueuePersist(data.key, data.bytes, !!data.ui || (cpuId >= 2 && cpuId <= 11));
    return;
  }
  if (data.t !== 'compile') return;
  const { slot, gen, key, bytes, hot, other } = data;
  const isHi = cpuId >= 2 && cpuId <= 11;
  // Fast cache hit: resolve immediately without queueing behind slow compiles!
  const existing = compiled.get(key);
  if (existing && bytesEqual(existing.bytes, bytes)) {
    const exportName = existing.exportName || 'f';
    existing.bmask = (existing.bmask || 0) | (1 << cpuId);
    enqueuePersist(key, existing.bytes, isHi);
    existing.promise.then(
      (module) => {
        try {
          const xfer = (bytes instanceof Uint8Array && bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength)
            ? [bytes.buffer] : undefined;
          port.postMessage({ t: 'compiled', slot, gen, key, bytes, module, exportName, other: !!other, hot: !!hot, cached: true }, xfer);
        } catch {}
        wakeUiCpu(cpuId, isHi);
        if (isHi) broadcastToCluster(cpuId, key, existing, module, exportName);
      },
      () => {
        try { port.postMessage({ t: 'compile-error', slot, gen, key }); } catch {}
      },
    );
    return;
  }
  const job = { cpuId, port, slot, gen, key, bytes, hot, other, isHi };
  if (isHi) hiQueue.push(job);
  else loQueue.push(job);
  pumpQueues();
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
    if (data.touchActive instanceof SharedArrayBuffer) {
      touchActiveView = new Int32Array(data.touchActive, 0, 1);
    }
    if (data.port) {
      ports.set(0, data.port);
      data.port.onmessage = (ev) => handlePortMessage(0, data.port, ev.data);
    }
    if (data.opfsJit && data.engineDigest) {
      initOpfsPrewarm(data.engineDigest, data.maxBytes);
      settleTimer = setTimeout(() => {
        settleTimer = null;
        bootSettled = true;
        if (writeQueue.length && !writeTimer) writeTimer = setTimeout(drainPersist, 200);
      }, FALLBACK_SETTLE_MS);
    }
    return;
  }
  if (data.t === 'boot-settled') {
    if (settleTimer) { clearTimeout(settleTimer); settleTimer = null; }
    if (!bootSettled) {
      bootSettled = true;
      if (offThreadWarm) console.log(`[jit-worker s${shardId}] off-thread Liftoff prewarm: ok=${warmOk} fail=${warmFail} mode=${warmPrefer64 ? 'wasm64' : 'wasm32'} super=${superBatches}/${superMerged}`);
      if (writeQueue.length && !writeTimer) writeTimer = setTimeout(drainPersist, 250);
    }
    return;
  }
  if (data.t === 'attach-ready' && data.buffer instanceof SharedArrayBuffer && Number.isFinite(data.byteOffset)) {
    jitReady = new Int32Array(data.buffer, data.byteOffset, 32);
    return;
  }
  if (data.t === 'attach' && data.port) {
    const cpuId = data.cpu;
    ports.get(cpuId)?.close();
    ports.set(cpuId, data.port);
    data.port.onmessage = (ev) => handlePortMessage(cpuId, data.port, ev.data);
    if (prewarmedItems.length) dripPrewarmToCpu(cpuId, data.port);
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
    drainPersist();
    try { opfsHandle?.flush(); } catch {}
    try { opfsHandle?.close(); } catch {}
    try { uiOpfsHandle?.flush(); } catch {}
    try { uiOpfsHandle?.close(); } catch {}
    opfsHandle = null;
    uiOpfsHandle = null;
    for (const p of ports.values()) p.close();
    ports.clear();
  }
};
