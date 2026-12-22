// SPDX-License-Identifier: AGPL-3.0-only
// Dedicated background WebAssembly JIT compiler + 2-lane UI-priority scheduler +
// direct UI-cluster broadcast + LZ4-compressed local OPFS hot JIT prewarm cache
// for Tabphone v14. Runs WebAssembly.compile() off vCPU threads, prioritizes
// UI/compositor/foreground-app CPUs (2..11) ahead of background daemons, shares
// canonical compiled modules directly across cluster siblings with zero CPU 0 hop,
// and stores hot UI + boot Wasm modules in OPFS via lz4.wasm.

import { initLz4Wasm, lz4Compress, lz4Decompress } from './lz4.mjs';

const DIR_NAME = 'tabphone-v10-jit-cache';
const FORMAT_VERSION = 2;
const RECORD_MAGIC = 0x54504a32; // 'TPJ2'
const FLAG_LZ4 = 1;
const FLAG_UI = 2;
const RECORD_HDR = 24; // [magic, keyHi, keyLo, rawLen, flags, compLen]
const MAX_OPFS_BYTES = 32 * 1024 * 1024;
const MAX_OPFS_ENTRIES = 16384;
const MAX_MEM_CACHE = 8192;
const PREWARM_BATCH = 16;
const FALLBACK_SETTLE_MS = 180000;
const MAX_CONCURRENT_HI = 8;
const MAX_CONCURRENT_LO_BOOT = 8;
const MAX_CONCURRENT_LO_POST = 4;
const ENABLE_CLUSTER_BROADCAST = true;
const MAX_CLUSTER_QUEUE = 128;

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
let opfsHandle = null;
let opfsWritePos = 0;
let opfsMaxBytes = MAX_OPFS_BYTES;
let opfsMaxEntries = MAX_OPFS_ENTRIES;
let opfsEnabled = false;
let bootSettled = false;
let jitReady = null;
const lastWake = new Float64Array(32);
const writeQueue = [];
let writeTimer = null;
let settleTimer = null;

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
  if (!opfsEnabled || !opfsHandle || persistedKeys.has(key) || persistedKeys.size >= opfsMaxEntries) return;
  if (bytes.byteLength < 64 || bytes.byteLength > 65536) return;
  persistedKeys.add(key);
  writeQueue.push({ key, bytes, isUi: !!isUi });
  if (bootSettled && !writeTimer) {
    writeTimer = setTimeout(drainPersist, 800);
  }
}

function drainPersist() {
  writeTimer = null;
  if (!opfsEnabled || !opfsHandle || !writeQueue.length) return;
  if (activeHi + activeLo > 0 || hiQueue.length > 0) {
    writeTimer = setTimeout(drainPersist, 1000);
    return;
  }
  const batch = writeQueue.splice(0, 16);
  for (const item of batch) {
    const rawLen = item.bytes.byteLength;
    const comp = rawLen >= 128 ? lz4Compress(item.bytes, lz4Hash, lz4Scratch, rawLen - 16) : null;
    const payload = comp || item.bytes;
    const recLen = RECORD_HDR + payload.byteLength;
    if (opfsWritePos + recLen > opfsMaxBytes) {
      opfsEnabled = false;
      writeQueue.length = 0;
      return;
    }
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
      const w = opfsHandle.write(rec, { at: opfsWritePos });
      if (w !== recLen) {
        opfsEnabled = false;
        writeQueue.length = 0;
        return;
      }
      opfsWritePos += recLen;
    } catch {
      opfsEnabled = false;
      writeQueue.length = 0;
      return;
    }
  }
  if (writeQueue.length) {
    writeTimer = setTimeout(drainPersist, 400);
  } else {
    try { opfsHandle.flush(); } catch {}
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

function broadcastToCluster(cpuId, key, entry, module) {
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
      q.push({ key, bytes: entry.bytes, module });
      queued = true;
    }
  }
  if (queued && !clusterFlushTimer) {
    clusterFlushTimer = setTimeout(flushClusterBroadcasts, 2);
  }
}

function startCompileJob(job) {
  const { cpuId, port, slot, gen, key, bytes, hot, other, isHi } = job;
  let entry = compiled.get(key);
  let promise;
  let cached = false;
  if (entry && bytesEqual(entry.bytes, bytes)) {
    promise = entry.promise;
    cached = true;
    entry.bmask = (entry.bmask || 0) | (1 << cpuId);
    enqueuePersist(key, entry.bytes, isHi);
  } else {
    const copy = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    promise = WebAssembly.compile(copy);
    entry = { bytes: copy, promise, bmask: 1 << cpuId };
    rememberCompiled(key, entry);
    if (hot || isHi) enqueuePersist(key, copy, isHi);
  }
  if (isHi) activeHi++;
  else activeLo++;
  promise.then(
    (module) => {
      if (isHi) activeHi = Math.max(0, activeHi - 1);
      else activeLo = Math.max(0, activeLo - 1);
      try {
        port.postMessage({ t: 'compiled', slot, gen, key, bytes, module, other: !!other, hot: !!hot, cached });
      } catch {}
      if (jitReady && bootSettled && isHi) {
        const now = performance.now();
        if (now - lastWake[cpuId] >= 2.0) {
          lastWake[cpuId] = now;
          Atomics.store(jitReady, cpuId, 1);
        }
      }
      if (isHi && (other || cached)) broadcastToCluster(cpuId, key, entry, module);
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

function pumpQueues() {
  while (hiQueue.length && activeHi < MAX_CONCURRENT_HI) {
    startCompileJob(hiQueue.shift());
  }
  const loCap = bootSettled ? MAX_CONCURRENT_LO_POST : MAX_CONCURRENT_LO_BOOT;
  while (loQueue.length && hiQueue.length === 0 && activeLo < loCap && (!bootSettled || activeHi < 4)) {
    startCompileJob(loQueue.shift());
  }
}

async function initOpfsPrewarm(engineDigest, maxBytes) {
  if (!engineDigest || !globalThis.navigator?.storage?.getDirectory) return;
  opfsMaxBytes = Math.max(512 * 1024, Math.ceil((maxBytes || MAX_OPFS_BYTES) / shardCount));
  opfsMaxEntries = Math.max(256, Math.ceil(MAX_OPFS_ENTRIES / shardCount));
  const metaName = `meta-s${shardId}.json`;
  const logName = `cache-s${shardId}.bin`;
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
    if (!match) {
      opfsHandle.truncate(0);
      opfsHandle.flush();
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
    } else {
      await ensureLz4();
      const size = opfsHandle.getSize();
      if (size > 0 && size <= opfsMaxBytes) {
        const buf = new Uint8Array(size);
        const got = opfsHandle.read(buf, { at: 0 });
        const dv = new DataView(buf.buffer, buf.byteOffset, got);
        let pos = 0;
        while (pos + RECORD_HDR <= got && prewarmRecords.length < opfsMaxEntries) {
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
          persistedKeys.add(key);
          prewarmRecords.push({ key, bytes, isUi: !!(flags & FLAG_UI) });
          pos += recLen;
        }
        // Prioritize UI-cluster (SpringBoard/backboardd/app) regions first so they
        // always fit inside prewarmedItems and warm up before early-boot daemons.
        if (prewarmRecords.length > 1) {
          const uiRecs = [];
          const bootRecs = [];
          for (const rec of prewarmRecords) {
            if (rec.isUi) uiRecs.push(rec);
            else bootRecs.push(rec);
          }
          prewarmRecords = uiRecs.concat(bootRecs);
        }
        opfsWritePos = pos;
        if (pos < got) opfsHandle.truncate(pos);
      } else if (size > opfsMaxBytes) {
        opfsHandle.truncate(0);
        opfsWritePos = 0;
      }
    }
    void ensureLz4();
    opfsEnabled = true;
  } catch {
    try { opfsHandle?.close(); } catch {}
    opfsHandle = null;
    opfsEnabled = false;
    return;
  }

  // Compile saved hot modules asynchronously in parallel batches and deliver directly
  // to CPU 0 and every attached secondary CPU off CPU 0 (late-attaching CPUs receive
  // prewarmedItems via dripPrewarmToCpu on attach).
  const cpu0 = ports.get(0);
  if (!cpu0 || !prewarmRecords.length) return;
  for (let i = 0; i < prewarmRecords.length; i += PREWARM_BATCH) {
    const slice = prewarmRecords.slice(i, i + PREWARM_BATCH);
    const results = await Promise.all(slice.map(async (item) => {
      try {
        const module = await WebAssembly.compile(item.bytes);
        const entry = { bytes: item.bytes, promise: Promise.resolve(module), bmask: 0 };
        rememberCompiled(item.key, entry);
        return { key: item.key, bytes: item.bytes, module, entry };
      } catch {
        return null;
      }
    }));
    const ok = results.filter(Boolean);
    if (ok.length) {
      for (const r of ok) {
        if (prewarmedItems.length < MAX_MEM_CACHE) prewarmedItems.push(r);
      }
      const msgItems = ok.map(({ key, bytes, module }) => ({ key, bytes, module }));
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
      batch.push({ key: r.key, bytes: r.bytes, module: r.module });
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
    existing.bmask = (existing.bmask || 0) | (1 << cpuId);
    enqueuePersist(key, existing.bytes, isHi);
    existing.promise.then(
      (module) => {
        try {
          port.postMessage({ t: 'compiled', slot, gen, key, bytes, module, other: !!other, hot: !!hot, cached: true });
        } catch {}
        if (jitReady && bootSettled && isHi) {
          const now = performance.now();
          if (now - lastWake[cpuId] >= 2.0) {
            lastWake[cpuId] = now;
            Atomics.store(jitReady, cpuId, 1);
          }
        }
        if (isHi) broadcastToCluster(cpuId, key, existing, module);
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
    if (writeTimer) { clearTimeout(writeTimer); writeTimer = null; }
    if (clusterFlushTimer) { clearTimeout(clusterFlushTimer); clusterFlushTimer = null; }
    clusterPending.clear();
    drainPersist();
    try { opfsHandle?.flush(); } catch {}
    try { opfsHandle?.close(); } catch {}
    opfsHandle = null;
    for (const p of ports.values()) p.close();
    ports.clear();
  }
};
