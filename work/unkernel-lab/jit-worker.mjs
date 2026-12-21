// SPDX-License-Identifier: AGPL-3.0-only
// Dedicated background WebAssembly JIT compiler + LZ4-compressed local OPFS
// hot JIT prewarm cache worker for Tabphone v10. Runs WebAssembly.compile()
// off vCPU threads and stores 3x more hot Wasm modules in OPFS via lz4.wasm.

import { initLz4Wasm, lz4Compress, lz4Decompress } from './lz4.mjs';

const DIR_NAME = 'tabphone-v10-jit-cache';
const FORMAT_VERSION = 2;
const RECORD_MAGIC = 0x54504a32; // 'TPJ2'
const FLAG_LZ4 = 1;
const RECORD_HDR = 24; // [magic, keyHi, keyLo, rawLen, flags, compLen]
const MAX_OPFS_BYTES = 32 * 1024 * 1024;
const MAX_OPFS_ENTRIES = 16384;
const MAX_MEM_CACHE = 8192;
const PREWARM_BATCH = 16;
const FALLBACK_SETTLE_MS = 180000;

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

let shardId = 0;
let shardCount = 1;
let opfsHandle = null;
let opfsWritePos = 0;
let opfsMaxBytes = MAX_OPFS_BYTES;
let opfsMaxEntries = MAX_OPFS_ENTRIES;
let opfsEnabled = false;
let bootSettled = false;
let activeCompiles = 0;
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

function enqueuePersist(key, bytes) {
  if (!opfsEnabled || !opfsHandle || persistedKeys.has(key) || persistedKeys.size >= opfsMaxEntries) return;
  if (bytes.byteLength < 64 || bytes.byteLength > 65536) return;
  persistedKeys.add(key);
  writeQueue.push({ key, bytes });
  if (bootSettled && !writeTimer) {
    writeTimer = setTimeout(drainPersist, 800);
  }
}

function drainPersist() {
  writeTimer = null;
  if (!opfsEnabled || !opfsHandle || !writeQueue.length) return;
  if (activeCompiles > 0) {
    writeTimer = setTimeout(drainPersist, 1000);
    return;
  }
  const batch = writeQueue.splice(0, 8);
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
      dv.setUint32(16, comp ? FLAG_LZ4 : 0, true);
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
    writeTimer = setTimeout(drainPersist, 500);
  } else {
    try { opfsHandle.flush(); } catch {}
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
          prewarmRecords.push({ key, bytes });
          pos += recLen;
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

  // Compile saved hot modules asynchronously in parallel batches and send to CPU 0
  // so they land in the shared modules.mjs LRU cache before iOS daemons need them.
  const cpu0 = ports.get(0);
  if (!cpu0 || !prewarmRecords.length) return;
  for (let i = 0; i < prewarmRecords.length; i += PREWARM_BATCH) {
    const slice = prewarmRecords.slice(i, i + PREWARM_BATCH);
    const results = await Promise.all(slice.map(async (item) => {
      try {
        const module = await WebAssembly.compile(item.bytes);
        rememberCompiled(item.key, { bytes: item.bytes, promise: Promise.resolve(module) });
        return { key: item.key, bytes: item.bytes, module };
      } catch {
        return null;
      }
    }));
    const ok = results.filter(Boolean);
    if (ok.length) {
      cpu0.postMessage({ t: 'prewarm-batch', items: ok });
    }
    // Yield briefly between batches so urgent live async compiles get immediate priority.
    await new Promise((r) => setTimeout(r, 0));
  }
}

function handlePortMessage(cpuId, port, data) {
  if (!data) return;
  if (data.t === 'record') {
    enqueuePersist(data.key, data.bytes);
    return;
  }
  if (data.t !== 'compile') return;
  const { slot, gen, key, bytes, hot, other } = data;
  let promise;
  const existing = compiled.get(key);
  if (existing && bytesEqual(existing.bytes, bytes)) {
    promise = existing.promise;
    enqueuePersist(key, existing.bytes);
  } else {
    const copy = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    promise = WebAssembly.compile(copy);
    rememberCompiled(key, { bytes: copy, promise });
    if (hot) enqueuePersist(key, copy);
  }
  activeCompiles++;
  promise.then(
    (module) => {
      activeCompiles = Math.max(0, activeCompiles - 1);
      port.postMessage({ t: 'compiled', slot, gen, key, bytes, module, other: !!other, hot: !!hot });
      if (jitReady && bootSettled && cpuId >= 2 && cpuId <= 11) {
        const now = performance.now();
        if (now - lastWake[cpuId] >= 2.0) {
          lastWake[cpuId] = now;
          Atomics.store(jitReady, cpuId, 1);
        }
      }
    },
    () => {
      activeCompiles = Math.max(0, activeCompiles - 1);
      port.postMessage({ t: 'compile-error', slot, gen, key });
    },
  );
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
    return;
  }
  if (data.t === 'close') {
    if (writeTimer) { clearTimeout(writeTimer); writeTimer = null; }
    drainPersist();
    try { opfsHandle?.flush(); } catch {}
    try { opfsHandle?.close(); } catch {}
    opfsHandle = null;
    for (const p of ports.values()) p.close();
    ports.clear();
  }
};
