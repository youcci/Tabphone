// SPDX-License-Identifier: AGPL-3.0-only
// Persistent local OPFS checkpoint storage for Tabphone v5.
// Streams LZ4-compressed 64 KiB guest RAM chunks (parallel across up to 4
// workers with bounded memory), incremental base+delta saves keyed by 64-bit
// chunk hashes, LZ4-compressed dirty 4 KiB disk overlays, and full live
// VirtualMetal WebGPU object state to/from local OPFS so a saved iOS session
// survives closing or reloading the browser tab.

import {
  CHUNK,
  newSnapshotMemory,
  setUsedChunks,
  snapshotHeader,
} from './vendor/js/core/snapshot.ts';
import { initLz4Wasm, isLz4WasmActive, processCheckpointChunk, hashChunk64, lz4Compress, lz4Decompress } from './lz4.mjs';

let lz4WasmModule = null;
let lz4WasmPromise = null;

async function ensureLz4Wasm() {
  if (lz4WasmModule) return lz4WasmModule;
  if (!lz4WasmPromise) {
    lz4WasmPromise = (async () => {
      if (typeof fetch !== 'function' || typeof WebAssembly?.compile !== 'function') return null;
      try {
        const res = await fetch(new URL('./lz4', import.meta.url));
        if (!res.ok) return null;
        const bytes = await res.arrayBuffer();
        const mod = await WebAssembly.compile(bytes);
        if (initLz4Wasm(mod)) {
          lz4WasmModule = mod;
          return mod;
        }
      } catch {}
      return null;
    })();
  }
  return lz4WasmPromise;
}

const DIR_NAME = 'tabphone-v5-checkpoint';
const LEGACY_DIR_NAME = 'tabphone-v4-checkpoint';
const META_NAME = 'meta.json';
const MEM_BASE_NAME = 'mem-base.bin';
const MEM_DELTA_NAME = 'mem-delta.bin';
const HASHES_NAME = 'hashes.bin';
const DISKS_NAME = 'disks.bin';
const METAL_NAME = 'metal.bin';
const FORMAT_VERSION = 2;
const FLAG_LZ4 = 1;
const BAND_CHUNKS = 4096; // 256 MiB of guest RAM per parallel compression band (4x fewer sync barriers)
const READ_BATCH_BYTES = 4 * 1024 * 1024; // 4 MiB per parallel decompression worker batch
const POOL_IDLE_MS = 60_000;
const METAL_CACHE_MAX_BYTES = 48 * 1024 * 1024;
const DISK_CACHE_MAX_BYTES = 32 * 1024 * 1024;

let warmPool = null;
let warmPoolSize = 0;
let warmPoolTimer = null;

// Content-addressed compressed caches so immutable .metallib blobs and unchanged
// dirty 4 KiB disk pages compress once and stream out at memcpy speed on delta saves.
const metalCompCache = new Map();
let metalCompCacheBytes = 0;
const diskPageCompCache = new Map();
let diskPageCompCacheBytes = 0;

function hashBytes64Key(bytes) {
  const n = bytes.byteLength;
  const aligned = n & ~3;
  let h1 = 0x811c9dc5 ^ n;
  let h2 = 0x9e3779b1 ^ (n << 7);
  if (aligned > 0 && ((bytes.byteOffset & 3) === 0)) {
    const [a, b] = hashChunk64(bytes, 0, aligned);
    h1 = Math.imul(h1 ^ a, 0x01000193);
    h2 = Math.imul(h2 ^ b, 0x85ebca6b);
  } else {
    for (let i = 0; i < aligned; i += 4) {
      const w = bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24);
      h1 = Math.imul(h1 ^ w, 0x01000193);
      h2 = Math.imul(h2 ^ (w >>> 11) ^ w, 0x85ebca6b);
    }
  }
  for (let i = aligned; i < n; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 0x01000193);
    h2 = Math.imul(h2 ^ (bytes[i] << 5), 0x85ebca6b);
  }
  return `${n}:${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}`;
}

function getCachedMetalBlob(key) {
  const entry = metalCompCache.get(key);
  if (!entry) return null;
  metalCompCache.delete(key);
  metalCompCache.set(key, entry);
  return entry;
}

function putCachedMetalBlob(key, entry) {
  const sz = entry.payload.byteLength;
  if (sz > 16 * 1024 * 1024) return;
  const prev = metalCompCache.get(key);
  if (prev) {
    metalCompCacheBytes -= prev.payload.byteLength;
    metalCompCache.delete(key);
  }
  while (metalCompCacheBytes + sz > METAL_CACHE_MAX_BYTES && metalCompCache.size > 0) {
    const firstKey = metalCompCache.keys().next().value;
    const firstVal = metalCompCache.get(firstKey);
    metalCompCache.delete(firstKey);
    metalCompCacheBytes -= firstVal.payload.byteLength;
  }
  metalCompCache.set(key, entry);
  metalCompCacheBytes += sz;
}

function getCachedDiskPage(slotKey, contentKey) {
  const entry = diskPageCompCache.get(slotKey);
  if (!entry || entry.contentKey !== contentKey) return null;
  return entry;
}

function putCachedDiskPage(slotKey, contentKey, packedRecord) {
  const sz = packedRecord.byteLength;
  const prev = diskPageCompCache.get(slotKey);
  if (prev) {
    diskPageCompCacheBytes -= prev.packed.byteLength;
    diskPageCompCache.delete(slotKey);
  }
  while (diskPageCompCacheBytes + sz > DISK_CACHE_MAX_BYTES && diskPageCompCache.size > 0) {
    const firstKey = diskPageCompCache.keys().next().value;
    const firstVal = diskPageCompCache.get(firstKey);
    diskPageCompCache.delete(firstKey);
    diskPageCompCacheBytes -= firstVal.packed.byteLength;
  }
  diskPageCompCache.set(slotKey, { contentKey, packed: packedRecord });
  diskPageCompCacheBytes += sz;
}

function acquireWorkerPool(count, lz4Mod = null) {
  if (typeof Worker !== 'function' || count <= 1) return null;
  if (warmPoolTimer) {
    clearTimeout(warmPoolTimer);
    warmPoolTimer = null;
  }
  if (warmPool && warmPoolSize === count && !warmPool.isDead()) {
    return warmPool;
  }
  if (warmPool) {
    warmPool.close();
    warmPool = null;
    warmPoolSize = 0;
  }
  warmPool = createWorkerPool(count, lz4Mod);
  warmPoolSize = warmPool ? warmPool.size : 0;
  return warmPool;
}

function releaseWorkerPool() {
  if (!warmPool) return;
  if (warmPool.isDead()) {
    warmPool.close();
    warmPool = null;
    warmPoolSize = 0;
    return;
  }
  if (warmPoolTimer) clearTimeout(warmPoolTimer);
  warmPoolTimer = setTimeout(() => {
    warmPoolTimer = null;
    if (warmPool) {
      warmPool.close();
      warmPool = null;
      warmPoolSize = 0;
    }
  }, POOL_IDLE_MS);
  if (typeof warmPoolTimer.unref === 'function') warmPoolTimer.unref();
}

export function closeCheckpointPool() {
  if (warmPoolTimer) {
    clearTimeout(warmPoolTimer);
    warmPoolTimer = null;
  }
  if (warmPool) {
    warmPool.close();
    warmPool = null;
    warmPoolSize = 0;
  }
  metalCompCache.clear();
  metalCompCacheBytes = 0;
  diskPageCompCache.clear();
  diskPageCompCacheBytes = 0;
}

export function stampMatches(a, b) {
  if (!a || !b) return false;
  return (
    Number(a.rootSize) === Number(b.rootSize) &&
    Number(a.rootMtime) === Number(b.rootMtime) &&
    Number(a.dataSize) === Number(b.dataSize) &&
    Number(a.dataMtime) === Number(b.dataMtime)
  );
}

async function getRootDir(opfsRoot) {
  if (opfsRoot) return opfsRoot;
  if (!globalThis.navigator?.storage?.getDirectory) return null;
  return navigator.storage.getDirectory();
}

function createWorkerPool(count, lz4Mod = null) {
  if (typeof Worker !== 'function' || count <= 1) return null;
  const workers = [];
  let nextId = 1;
  try {
    for (let i = 0; i < count; i++) {
      const w = new Worker(new URL('./ckpt-worker.js', import.meta.url), { type: 'module' });
      if (lz4Mod) {
        try { w.postMessage({ op: 'init-wasm', module: lz4Mod }); } catch {}
      }
      const pending = new Map();
      const slot = { w, pending, dead: null };
      const failSlot = (msg) => {
        const err = Error(msg || 'Checkpoint worker error');
        slot.dead = err;
        for (const p of pending.values()) p.reject(err);
        pending.clear();
      };
      w.onmessage = ({ data }) => {
        const p = pending.get(data?.id);
        if (!p) return;
        pending.delete(data.id);
        if (data.ok) p.resolve(data);
        else p.reject(Error(data.error || 'Checkpoint worker failed'));
      };
      w.onerror = (ev) => failSlot(ev?.message || 'Checkpoint worker error');
      w.onmessageerror = () => failSlot('Checkpoint worker message error');
      workers.push(slot);
    }
  } catch {
    for (const item of workers) item.w.terminate();
    return null;
  }
  return {
    size: workers.length,
    isDead() {
      return workers.some((slot) => !!slot.dead);
    },
    run(idx, msg, transfer = []) {
      const slot = workers[idx % workers.length];
      if (slot.dead) return Promise.reject(slot.dead);
      const id = nextId++;
      return new Promise((resolve, reject) => {
        slot.pending.set(id, { resolve, reject });
        try {
          slot.w.postMessage({ ...msg, id }, transfer);
        } catch (err) {
          slot.pending.delete(id);
          reject(err);
        }
      });
    },
    close() {
      for (const item of workers) item.w.terminate();
    },
  };
}

function compressBandLocal(mem, startChunk, endChunk, baseHashes, hashTable, scratchComp) {
  const count = endChunk - startChunk;
  const newHashes = new Uint32Array(count * 2);
  const zeroed = [];
  const records = [];
  let totalPacked = 0;
  let nonZeroCount = 0;
  let changedCount = 0;

  for (let i = 0; i < count; i++) {
    const c = startChunk + i;
    const off = c * CHUNK;
    const bh1 = baseHashes ? baseHashes[c * 2] : 0;
    const bh2 = baseHashes ? baseHashes[c * 2 + 1] : 0;
    const res = processCheckpointChunk(
      mem, off, CHUNK, bh1, bh2, !!baseHashes, hashTable, scratchComp, CHUNK - 64,
    );
    if (res.zero) {
      if (baseHashes && (bh1 | bh2) !== 0) {
        zeroed.push(c);
      }
      continue;
    }
    nonZeroCount++;
    newHashes[i * 2] = res.h1;
    newHashes[i * 2 + 1] = res.h2;
    if (!res.changed) continue;
    changedCount++;
    if (res.compressed) {
      records.push({ c, flags: FLAG_LZ4, bytes: res.compressed });
      totalPacked += 12 + res.compressed.byteLength;
    } else {
      const slice = mem.subarray(off, off + CHUNK);
      records.push({ c, flags: 0, bytes: slice.slice() });
      totalPacked += 12 + CHUNK;
    }
  }

  const packed = new Uint8Array(totalPacked);
  const dv = new DataView(packed.buffer);
  let pos = 0;
  for (const r of records) {
    dv.setUint32(pos, r.c, true);
    dv.setUint32(pos + 4, r.flags, true);
    dv.setUint32(pos + 8, r.bytes.byteLength, true);
    packed.set(r.bytes, pos + 12);
    pos += 12 + r.bytes.byteLength;
  }
  return { startChunk, packed, newHashes, zeroed, nonZeroCount, changedCount };
}

function decompressBatchLocal(mem, packed) {
  const dv = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  const restored = [];
  let pos = 0;
  while (pos + 12 <= packed.byteLength) {
    const c = dv.getUint32(pos, true);
    const flags = dv.getUint32(pos + 4, true);
    const len = dv.getUint32(pos + 8, true);
    pos += 12;
    if (pos + len > packed.byteLength) throw Error('Truncated compressed checkpoint chunk');
    const dst = mem.subarray(c * CHUNK, c * CHUNK + CHUNK);
    if (flags & FLAG_LZ4) {
      lz4Decompress(packed.subarray(pos, pos + len), CHUNK, dst);
    } else {
      if (len !== CHUNK) throw Error('Invalid raw checkpoint chunk length');
      dst.set(packed.subarray(pos, pos + len));
    }
    restored.push(c);
    pos += len;
  }
  return restored;
}

async function readMeta(dir) {
  try {
    const metaHandle = await dir.getFileHandle(META_NAME, { create: false });
    const file = await metaHandle.getFile();
    return JSON.parse(await file.text());
  } catch {
    return null;
  }
}

export async function inspectOpfsCheckpoint(stamp = null, opfsRoot = null) {
  try {
    const root = await getRootDir(opfsRoot);
    if (!root) return null;
    const dir = await root.getDirectoryHandle(DIR_NAME, { create: false });
    const meta = await readMeta(dir);
    if (meta?.version !== FORMAT_VERSION || !meta.kernelHeader || !meta.stamp) return null;
    return {
      valid: true,
      matchesStamp: stamp ? stampMatches(meta.stamp, stamp) : true,
      savedAt: meta.savedAt,
      cpus: meta.cpus,
      memoryMiB: meta.memoryMiB,
      online: !!meta.online,
      totalBytes: meta.totalBytes || 0,
      uncompressedBytes: meta.uncompressedBytes || 0,
      baseBytes: meta.baseBytes || 0,
      deltaBytes: meta.deltaBytes || 0,
      incremental: !!meta.incremental,
      memChunksCount: meta.memChunksCount || 0,
      deltaChunksCount: meta.deltaChunksCount || 0,
      diskPagesCount: meta.diskPagesCount || 0,
      fingerprint: meta.kernelHeader.fingerprint || '',
      stamp: meta.stamp,
    };
  } catch {
    return null;
  }
}

export async function clearOpfsCheckpoint(opfsRoot = null) {
  let cleared = false;
  try {
    const root = await getRootDir(opfsRoot);
    if (!root) return false;
    try { await root.removeEntry(DIR_NAME, { recursive: true }); cleared = true; } catch {}
    try { await root.removeEntry(LEGACY_DIR_NAME, { recursive: true }); cleared = true; } catch {}
    return cleared;
  } catch {
    return cleared;
  }
}

function readSyncFile(handle, len) {
  const out = new Uint8Array(len);
  let off = 0;
  while (off < len) {
    const r = handle.read(out.subarray(off), { at: off });
    if (r <= 0) throw Error('Truncated OPFS file');
    off += r;
  }
  return out;
}

function writeSyncAll(handle, bytes, at) {
  if (!bytes.byteLength) return at;
  const w = handle.write(bytes, { at });
  if (w !== bytes.byteLength) throw Error('Short OPFS write');
  return at + w;
}

const STREAM_READ_BYTES = 16 * 1024 * 1024; // 16 MiB contiguous OPFS read window

function readSyncSlice(handle, offset, length) {
  const buf = new Uint8Array(length);
  let off = 0;
  while (off < length) {
    const r = handle.read(buf.subarray(off), { at: offset + off });
    if (r <= 0) throw Error('Truncated OPFS stream read');
    off += r;
  }
  return buf;
}

// Parse complete 12-byte-header chunk records inside a contiguous buffer and
// split them cleanly on record boundaries across `workerCount` batches.
function splitChunkBuffer(buf, workerCount) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const total = buf.byteLength;
  const target = Math.max(READ_BATCH_BYTES, Math.ceil(total / Math.max(1, workerCount)));
  const batches = [];
  let pos = 0;
  let batchStart = 0;
  while (pos + 12 <= total) {
    const len = dv.getUint32(pos + 8, true);
    if (len > CHUNK) throw Error('Invalid checkpoint chunk record');
    if (pos + 12 + len > total) break; // partial record at tail of window
    if (pos > batchStart && (pos - batchStart) + 12 + len > target && batches.length + 1 < workerCount) {
      batches.push(buf.slice(batchStart, pos));
      batchStart = pos;
    }
    pos += 12 + len;
  }
  if (pos > batchStart) {
    batches.push(buf.slice(batchStart, pos));
  }
  return { batches, consumed: pos };
}

async function restorePackedStream(handle, totalBytes, mem, used, pool, canParallel) {
  if (!totalBytes) return;
  const workerCount = canParallel && pool ? pool.size : 1;
  let filePos = 0;
  let inflight = null;

  const consumeResults = (results) => {
    for (const r of results) {
      const list = r.restored ?? r;
      for (const c of list) {
        if (c < used.length) used[c] = 1;
      }
    }
  };

  while (filePos < totalBytes) {
    const winLen = Math.min(STREAM_READ_BYTES, totalBytes - filePos);
    const windowBuf = readSyncSlice(handle, filePos, winLen);
    const { batches, consumed } = splitChunkBuffer(windowBuf, workerCount);
    if (consumed === 0) {
      // Single record or truncated header/payload at EOF.
      if (filePos + 12 > totalBytes) throw Error('Truncated checkpoint chunk header');
      const dv = new DataView(windowBuf.buffer, windowBuf.byteOffset, windowBuf.byteLength);
      const len = dv.getUint32(8, true);
      if (len > CHUNK || filePos + 12 + len > totalBytes) throw Error('Invalid checkpoint chunk record');
      throw Error('Truncated checkpoint chunk payload');
    }
    filePos += consumed;

    // Finish previous wave before dispatching the next wave so we overlap
    // the synchronous OPFS read of wave N+1 with worker LZ4 decompression of wave N!
    if (inflight) {
      consumeResults(await inflight);
      inflight = null;
    }

    if (canParallel && pool && batches.length > 1) {
      inflight = Promise.all(batches.map((packed, idx) =>
        pool.run(idx, { op: 'decompress', sab: mem.buffer, byteOffset: mem.byteOffset, packed }, [packed.buffer])
      ));
    } else {
      for (const packed of batches) {
        const restored = decompressBatchLocal(mem, packed);
        for (const c of restored) {
          if (c < used.length) used[c] = 1;
        }
      }
    }
  }
  if (inflight) {
    consumeResults(await inflight);
  }
}

export async function saveOpfsCheckpoint({
  snapshot,
  disks,
  gpu,
  stamp,
  online = false,
  cpus,
  memoryMiB,
  opfsRoot = null,
  workers = 4,
}) {
  const t0 = performance.now();
  const root = await getRootDir(opfsRoot);
  if (!root) throw Error('OPFS storage is unavailable in this browser');
  const dir = await root.getDirectoryHandle(DIR_NAME, { create: true });

  const mem = snapshot.memory;
  const totalChunks = Math.floor(mem.byteLength / CHUNK);

  // Check if we can perform an incremental delta save against an existing valid base.
  let prevMeta = await readMeta(dir);
  let baseHashes = null;
  if (
    prevMeta?.version === FORMAT_VERSION &&
    stampMatches(prevMeta.stamp, stamp) &&
    prevMeta.kernelHeader?.memoryBytes === mem.byteLength &&
    prevMeta.baseBytes > 0 &&
    (prevMeta.deltaBytes || 0) < prevMeta.baseBytes * 0.5
  ) {
    try {
      const hashFile = await dir.getFileHandle(HASHES_NAME, { create: false });
      const hh = await hashFile.createSyncAccessHandle();
      try {
        const expectedLen = totalChunks * 8;
        if (hh.getSize() === expectedLen) {
          const raw = readSyncFile(hh, expectedLen);
          baseHashes = new Uint32Array(raw.buffer, raw.byteOffset, totalChunks * 2);
        }
      } finally {
        hh.close();
      }
    } catch {
      baseHashes = null;
    }
  }

  // Remove previous commit marker first so an interrupted save is never treated as valid.
  try { await dir.removeEntry(META_NAME); } catch {}

  const lz4Mod = await ensureLz4Wasm();
  const canParallel = typeof SharedArrayBuffer === 'function' &&
    mem.buffer instanceof SharedArrayBuffer &&
    typeof Worker === 'function' &&
    workers > 1;
  const pool = canParallel ? acquireWorkerPool(Math.min(workers, 4), lz4Mod) : null;

  let baseBytes = 0;
  let deltaBytes = 0;
  let baseChunksCount = 0;
  let deltaChunksCount = 0;
  let memChunksCount = 0;
  let zeroedChunks = [];
  let incremental = false;
  let uncompressedBytes = 0;

  const localHashTable = new Int32Array(1 << 14);
  const localScratch = new Uint8Array(CHUNK + 256);

  async function compressAll(targetHandle, compareHashes, collectFullHashes) {
    targetHandle.truncate(0);
    let pos = 0;
    let totalNonZero = 0;
    let totalChanged = 0;
    const allZeroed = [];
    const fullHashes = collectFullHashes ? new Uint32Array(totalChunks * 2) : null;

    for (let bandStart = 0; bandStart < totalChunks; bandStart += BAND_CHUNKS) {
      const bandEnd = Math.min(totalChunks, bandStart + BAND_CHUNKS);
      let results;
      if (pool) {
        const n = pool.size;
        const step = Math.ceil((bandEnd - bandStart) / n);
        const jobs = [];
        for (let i = 0; i < n; i++) {
          const s = bandStart + i * step;
          if (s >= bandEnd) break;
          const e = Math.min(bandEnd, s + step);
          const subHashes = compareHashes ? compareHashes.slice(s * 2, e * 2) : null;
          jobs.push(pool.run(i, {
            op: 'compress',
            sab: mem.buffer,
            byteOffset: mem.byteOffset,
            startChunk: s,
            endChunk: e,
            baseHashes: subHashes,
          }, subHashes ? [subHashes.buffer] : []));
        }
        results = await Promise.all(jobs);
      } else {
        results = [compressBandLocal(mem, bandStart, bandEnd, compareHashes, localHashTable, localScratch)];
      }

      for (const r of results) {
        totalNonZero += r.nonZeroCount;
        totalChanged += r.changedCount;
        if (r.zeroed.length) {
          for (const z of r.zeroed) allZeroed.push(z);
        }
        if (fullHashes) {
          fullHashes.set(r.newHashes, r.startChunk * 2);
        }
        if (r.packed.byteLength > 0) {
          pos = writeSyncAll(targetHandle, r.packed, pos);
        }
      }
    }
    targetHandle.flush();
    return { bytes: pos, nonZero: totalNonZero, changed: totalChanged, zeroed: allZeroed, fullHashes };
  }

  try {
    // 1. Compress guest RAM chunks (incremental delta when valid base exists, else full base).
    if (baseHashes) {
      const deltaFile = await dir.getFileHandle(MEM_DELTA_NAME, { create: true });
      const dh = await deltaFile.createSyncAccessHandle();
      let deltaRes;
      try {
        deltaRes = await compressAll(dh, baseHashes, false);
      } finally {
        dh.close();
      }
      // If delta stayed compact (<= 50% of base size), keep base untouched!
      if (deltaRes.bytes <= prevMeta.baseBytes * 0.5) {
        incremental = true;
        baseBytes = prevMeta.baseBytes;
        baseChunksCount = prevMeta.baseChunksCount || prevMeta.memChunksCount;
        deltaBytes = deltaRes.bytes;
        deltaChunksCount = deltaRes.changed;
        memChunksCount = deltaRes.nonZero;
        zeroedChunks = deltaRes.zeroed;
      } else {
        baseHashes = null; // Fall through to compacted full base write.
      }
    }

    if (!incremental) {
      const baseFile = await dir.getFileHandle(MEM_BASE_NAME, { create: true });
      const bh = await baseFile.createSyncAccessHandle();
      let baseRes;
      try {
        baseRes = await compressAll(bh, null, true);
      } finally {
        bh.close();
      }
      baseBytes = baseRes.bytes;
      baseChunksCount = baseRes.nonZero;
      memChunksCount = baseRes.nonZero;
      deltaBytes = 0;
      deltaChunksCount = 0;
      zeroedChunks = [];

      const hashFile = await dir.getFileHandle(HASHES_NAME, { create: true });
      const hh = await hashFile.createSyncAccessHandle();
      try {
        hh.truncate(0);
        writeSyncAll(hh, new Uint8Array(baseRes.fullHashes.buffer, baseRes.fullHashes.byteOffset, baseRes.fullHashes.byteLength), 0);
        hh.flush();
      } finally {
        hh.close();
      }

      const deltaFile = await dir.getFileHandle(MEM_DELTA_NAME, { create: true });
      const dh = await deltaFile.createSyncAccessHandle();
      try {
        dh.truncate(0);
        dh.flush();
      } finally {
        dh.close();
      }
    }
    uncompressedBytes += memChunksCount * (CHUNK + 4);

    // 2. Write LZ4-compressed dirty 4 KiB disk overlay pages to disks.bin (content-cached + parallel).
    let diskPagesCount = 0;
    let diskBytes = 0;
    let diskCacheHits = 0;
    {
      const diskFile = await dir.getFileHandle(DISKS_NAME, { create: true });
      const handle = await diskFile.createSyncAccessHandle();
      try {
        handle.truncate(0);
        let pos = 0;
        const missPages = [];
        for (let diskId = 0; diskId < disks.layers.length; diskId++) {
          const layer = disks.layers[diskId];
          if (!layer?.size) continue;
          for (const [pageIdx, bytes] of layer.entries()) {
            uncompressedBytes += 16 + bytes.byteLength;
            const slotKey = `${diskId}:${pageIdx}`;
            const contentKey = hashBytes64Key(bytes);
            const cached = getCachedDiskPage(slotKey, contentKey);
            if (cached) {
              pos = writeSyncAll(handle, cached.packed, pos);
              diskPagesCount++;
              diskCacheHits++;
            } else {
              missPages.push({ diskId, pageIdx, bytes, slotKey, contentKey });
            }
          }
        }
        if (pool && missPages.length >= 32) {
          const batchPages = 256;
          const n = pool.size;
          for (let i = 0; i < missPages.length; i += batchPages * n) {
            const jobs = [];
            const slices = [];
            for (let w = 0; w < n; w++) {
              const s = i + w * batchPages;
              if (s >= missPages.length) break;
              const slice = missPages.slice(s, Math.min(missPages.length, s + batchPages));
              slices.push(slice);
              jobs.push(pool.run(w, {
                op: 'compress-disks',
                items: slice.map((it) => ({ diskId: it.diskId, pageIdx: it.pageIdx, bytes: it.bytes })),
              }));
            }
            const results = await Promise.all(jobs);
            for (let wi = 0; wi < results.length; wi++) {
              const r = results[wi];
              const slice = slices[wi];
              if (r.packed.byteLength > 0) {
                pos = writeSyncAll(handle, r.packed, pos);
                // Populate per-page compressed record cache from packed worker output.
                const dv = new DataView(r.packed.buffer, r.packed.byteOffset, r.packed.byteLength);
                let off = 0;
                for (let k = 0; k < slice.length && off + 24 <= r.packed.byteLength; k++) {
                  const compLen = dv.getUint32(off + 20, true);
                  const recLen = 24 + compLen;
                  if (off + recLen <= r.packed.byteLength) {
                    putCachedDiskPage(slice[k].slotKey, slice[k].contentKey, r.packed.slice(off, off + recLen));
                  }
                  off += recLen;
                }
              }
              diskPagesCount += r.count;
            }
          }
        } else {
          for (const item of missPages) {
            const rawLen = item.bytes.byteLength;
            const comp = rawLen >= 64 ? lz4Compress(item.bytes, localHashTable, localScratch, rawLen - 16) : null;
            const payload = comp || item.bytes;
            const rec = new Uint8Array(24 + payload.byteLength);
            const dv = new DataView(rec.buffer);
            dv.setUint32(0, item.diskId, true);
            dv.setUint32(4, rawLen, true);
            dv.setFloat64(8, item.pageIdx, true);
            dv.setUint32(16, comp ? FLAG_LZ4 : 0, true);
            dv.setUint32(20, payload.byteLength, true);
            rec.set(payload, 24);
            pos = writeSyncAll(handle, rec, pos);
            putCachedDiskPage(item.slotKey, item.contentKey, rec);
            diskPagesCount++;
          }
        }
        handle.flush();
        diskBytes = pos;
      } finally {
        handle.close();
      }
    }

    // 3. Snapshot VirtualMetal WebGPU state and write LZ4-compressed binary blobs to metal.bin (content-cached + parallel).
    const { state: metalState, blobs } = await gpu.snapshotState();
    const inputBlobIdx = blobs.length;
    blobs.push(snapshot.input?.byteLength ? snapshot.input : new Uint8Array(0));
    const metalBlobs = new Array(blobs.length);
    let metalBytes = 0;
    let metalCacheHits = 0;
    {
      const metalFile = await dir.getFileHandle(METAL_NAME, { create: true });
      const handle = await metalFile.createSyncAccessHandle();
      try {
        handle.truncate(0);
        let pos = 0;
        const prepared = new Array(blobs.length);
        const misses = [];
        for (let idx = 0; idx < blobs.length; idx++) {
          const b = blobs[idx];
          const rawLen = b.byteLength;
          uncompressedBytes += rawLen;
          if (rawLen === 0) {
            prepared[idx] = { rawLen: 0, flags: 0, payload: null };
            continue;
          }
          const key = rawLen >= 64 && rawLen <= 16 * 1024 * 1024 ? hashBytes64Key(b) : null;
          const cached = key ? getCachedMetalBlob(key) : null;
          if (cached && cached.rawLen === rawLen) {
            prepared[idx] = cached;
            metalCacheHits++;
          } else {
            misses.push({ idx, bytes: b, key });
          }
        }
        if (pool && misses.length >= 4) {
          const waveSize = pool.size * 4;
          for (let start = 0; start < misses.length; start += waveSize) {
            const end = Math.min(misses.length, start + waveSize);
            const buckets = Array.from({ length: pool.size }, () => []);
            const keysByIdx = new Map();
            for (let m = start; m < end; m++) {
              const item = misses[m];
              keysByIdx.set(item.idx, item.key);
              buckets[(m - start) % pool.size].push({ idx: item.idx, bytes: item.bytes });
            }
            const jobs = [];
            for (let w = 0; w < buckets.length; w++) {
              if (!buckets[w].length) continue;
              const transfer = buckets[w]
                .filter((it) => it.bytes.byteLength > 0 && it.bytes.buffer instanceof ArrayBuffer && it.bytes.byteOffset === 0 && it.bytes.byteLength === it.bytes.buffer.byteLength)
                .map((it) => it.bytes.buffer);
              jobs.push(pool.run(w, { op: 'compress-blobs', items: buckets[w] }, transfer));
            }
            const results = await Promise.all(jobs);
            for (const r of results) {
              for (const item of r.results) {
                const entry = { rawLen: item.rawLen, flags: item.flags, payload: item.payload };
                prepared[item.idx] = entry;
                const key = keysByIdx.get(item.idx);
                if (key && item.payload.byteLength > 0) putCachedMetalBlob(key, entry);
              }
            }
          }
        } else {
          for (const item of misses) {
            const rawLen = item.bytes.byteLength;
            const comp = rawLen >= 64 && rawLen <= 16 * 1024 * 1024
              ? lz4Compress(item.bytes, localHashTable, null, rawLen - 32)
              : null;
            const payload = comp || item.bytes;
            const entry = { rawLen, flags: comp ? FLAG_LZ4 : 0, payload };
            prepared[item.idx] = entry;
            if (item.key && payload.byteLength > 0) {
              putCachedMetalBlob(item.key, { rawLen, flags: entry.flags, payload: comp ? payload : payload.slice() });
            }
          }
        }
        for (let idx = 0; idx < prepared.length; idx++) {
          const item = prepared[idx];
          if (!item || item.rawLen === 0) {
            metalBlobs[idx] = [pos, 0, 0, 0];
            continue;
          }
          pos = writeSyncAll(handle, item.payload, pos);
          metalBlobs[idx] = [pos - item.payload.byteLength, item.payload.byteLength, item.rawLen, item.flags];
        }
        handle.flush();
        metalBytes = pos;
      } finally {
        handle.close();
      }
    }

    // 4. Write meta.json last as atomic commit marker.
    let totalBytes = baseBytes + deltaBytes + diskBytes + metalBytes;
    const meta = {
      version: FORMAT_VERSION,
      savedAt: Date.now(),
      stamp: {
        rootSize: Number(stamp.rootSize || 0),
        rootMtime: Number(stamp.rootMtime || 0),
        dataSize: Number(stamp.dataSize || 0),
        dataMtime: Number(stamp.dataMtime || 0),
      },
      online: !!online,
      cpus,
      memoryMiB,
      incremental,
      baseBytes,
      deltaBytes,
      baseChunksCount,
      deltaChunksCount,
      zeroedChunks,
      memChunksCount,
      diskPagesCount,
      totalBytes,
      uncompressedBytes,
      kernelHeader: snapshotHeader(snapshot, memChunksCount),
      inputBlobIdx,
      metalState,
      metalBlobs,
    };
    const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
    {
      const metaFile = await dir.getFileHandle(META_NAME, { create: true });
      const handle = await metaFile.createSyncAccessHandle();
      try {
        handle.truncate(0);
        writeSyncAll(handle, metaBytes, 0);
        handle.flush();
        totalBytes += metaBytes.byteLength;
      } finally {
        handle.close();
      }
    }

    return {
      totalBytes,
      uncompressedBytes,
      baseBytes,
      deltaBytes,
      incremental,
      memChunksCount,
      deltaChunksCount,
      diskPagesCount,
      diskCacheHits,
      metalCacheHits,
      savedAt: meta.savedAt,
      savedMs: Math.round(performance.now() - t0),
      wasmLz4: isLz4WasmActive(),
    };
  } finally {
    releaseWorkerPool();
  }
}

export async function loadOpfsCheckpoint({
  disks,
  gpu,
  stamp,
  opfsRoot = null,
  workers = 4,
}) {
  const t0 = performance.now();
  const root = await getRootDir(opfsRoot);
  if (!root) throw Error('OPFS storage is unavailable in this browser');
  const dir = await root.getDirectoryHandle(DIR_NAME, { create: false });
  const meta = await readMeta(dir);
  if (meta?.version !== FORMAT_VERSION) throw Error('Unsupported saved session format');
  if (!stampMatches(meta.stamp, stamp)) {
    throw Error('Selected rootfs.img/data.img do not match the saved browser session');
  }

  const h = meta.kernelHeader;
  const memory = newSnapshotMemory(h.memoryBytes);
  const used = new Uint8Array(Math.ceil(h.memoryBytes / CHUNK));

  const lz4Mod = await ensureLz4Wasm();
  const canParallel = typeof SharedArrayBuffer === 'function' &&
    memory.buffer instanceof SharedArrayBuffer &&
    typeof Worker === 'function' &&
    workers > 1;
  const pool = canParallel ? acquireWorkerPool(Math.min(workers, 4), lz4Mod) : null;

  try {
    // 1. Stream & decompress mem-base.bin into guest RAM in parallel.
    {
      const baseFile = await dir.getFileHandle(MEM_BASE_NAME, { create: false });
      const handle = await baseFile.createSyncAccessHandle();
      try {
        await restorePackedStream(handle, meta.baseBytes, memory, used, pool, canParallel);
      } finally {
        handle.close();
      }
    }

    // 2. Apply incremental zeroed chunks & delta chunks if present.
    if (Array.isArray(meta.zeroedChunks) && meta.zeroedChunks.length) {
      for (const c of meta.zeroedChunks) {
        if (c < used.length) {
          memory.fill(0, c * CHUNK, (c + 1) * CHUNK);
          used[c] = 0;
        }
      }
    }
    if (meta.deltaBytes > 0) {
      const deltaFile = await dir.getFileHandle(MEM_DELTA_NAME, { create: false });
      const handle = await deltaFile.createSyncAccessHandle();
      try {
        await restorePackedStream(handle, meta.deltaBytes, memory, used, pool, canParallel);
      } finally {
        handle.close();
      }
    }
    setUsedChunks(memory, used);

    // 3. Restore LZ4-compressed dirty 4 KiB disk overlay pages via contiguous 16 MiB
    // streaming OPFS reads (eliminating ~70k per-page header syscalls) + pipelined 4-worker LZ4.
    for (const layer of disks.layers) layer?.clear();
    {
      const diskFile = await dir.getFileHandle(DISKS_NAME, { create: false });
      const handle = await diskFile.createSyncAccessHandle();
      try {
        const diskFileSize = handle.getSize();
        let filePos = 0;
        let seenPages = 0;
        const usePool = !!(pool && meta.diskPagesCount >= 32);
        const workerCount = usePool ? pool.size : 1;
        let inflight = null;

        const applyDiskResults = (results) => {
          for (const r of results) {
            for (const e of r.entries) {
              if (e.diskId >= disks.layers.length) throw Error('Invalid saved disk overlay record');
              disks.layers[e.diskId].set(e.pageIdx, r.rawOut.slice(e.off, e.off + e.len));
            }
          }
        };

        while (seenPages < meta.diskPagesCount && filePos < diskFileSize) {
          const winLen = Math.min(STREAM_READ_BYTES, diskFileSize - filePos);
          const win = readSyncSlice(handle, filePos, winLen);
          const dv = new DataView(win.buffer, win.byteOffset, win.byteLength);
          const target = Math.max(512 * 1024, Math.ceil(winLen / workerCount));
          const batches = [];
          let pos = 0;
          let batchStart = 0;
          while (seenPages < meta.diskPagesCount && pos + 24 <= winLen) {
            const diskId = dv.getUint32(pos, true);
            const rawLen = dv.getUint32(pos + 4, true);
            const compLen = dv.getUint32(pos + 20, true);
            if (diskId >= disks.layers.length || rawLen > 4096 || compLen > 4096 + 64) {
              throw Error('Invalid saved disk overlay record');
            }
            if (pos + 24 + compLen > winLen) break;
            if (usePool && pos > batchStart && (pos - batchStart) + 24 + compLen > target && batches.length + 1 < workerCount) {
              batches.push(win.slice(batchStart, pos));
              batchStart = pos;
            }
            pos += 24 + compLen;
            seenPages++;
          }
          if (pos === 0) throw Error('Truncated saved disk overlay record');
          filePos += pos;

          if (usePool) {
            if (pos > batchStart) batches.push(win.slice(batchStart, pos));
            if (inflight) {
              applyDiskResults(await inflight);
              inflight = null;
            }
            inflight = Promise.all(batches.map((packed, idx) =>
              pool.run(idx, { op: 'decompress-disks', packed }, [packed.buffer])
            ));
          } else {
            let p = 0;
            while (p < pos) {
              const diskId = dv.getUint32(p, true);
              const rawLen = dv.getUint32(p + 4, true);
              const pageIdx = dv.getFloat64(p + 8, true);
              const flags = dv.getUint32(p + 16, true);
              const compLen = dv.getUint32(p + 20, true);
              p += 24;
              const rawComp = win.subarray(p, p + compLen);
              p += compLen;
              const pageBytes = (flags & FLAG_LZ4)
                ? lz4Decompress(rawComp, rawLen)
                : rawComp.slice();
              disks.layers[diskId].set(pageIdx, pageBytes);
            }
          }
        }
        if (inflight) {
          applyDiskResults(await inflight);
        }
        if (seenPages !== meta.diskPagesCount) throw Error('Truncated saved disk overlay');
      } finally {
        handle.close();
      }
    }

    // 4. Read & decompress VirtualMetal binary blobs in bulk + parallel 4-worker batches.
    const blobs = new Array(meta.metalBlobs.length);
    {
      const metalFile = await dir.getFileHandle(METAL_NAME, { create: false });
      const handle = await metalFile.createSyncAccessHandle();
      try {
        const metalSize = handle.getSize();
        const wholeMetal = metalSize > 0 && metalSize <= 64 * 1024 * 1024
          ? readSyncSlice(handle, 0, metalSize)
          : null;
        const readBlob = (offset, compLen) => {
          if (wholeMetal) {
            if (offset + compLen > wholeMetal.byteLength) throw Error('Truncated saved Metal blob');
            return wholeMetal.slice(offset, offset + compLen);
          }
          return readSyncSlice(handle, offset, compLen);
        };
        if (pool && meta.metalBlobs.length >= 4) {
          const waveSize = pool.size * 8;
          for (let start = 0; start < meta.metalBlobs.length; start += waveSize) {
            const end = Math.min(meta.metalBlobs.length, start + waveSize);
            const buckets = Array.from({ length: pool.size }, () => []);
            for (let idx = start; idx < end; idx++) {
              const [offset, compLen, rawLen, flags] = meta.metalBlobs[idx];
              if (rawLen === 0) {
                blobs[idx] = new Uint8Array(0);
                continue;
              }
              const buf = readBlob(offset, compLen);
              if (!(flags & FLAG_LZ4)) {
                blobs[idx] = buf;
              } else {
                buckets[(idx - start) % pool.size].push({ idx, buf, rawLen, flags });
              }
            }
            const jobs = [];
            for (let w = 0; w < buckets.length; w++) {
              if (!buckets[w].length) continue;
              const transfer = buckets[w].map((it) => it.buf.buffer);
              jobs.push(pool.run(w, { op: 'decompress-blobs', items: buckets[w] }, transfer));
            }
            if (jobs.length) {
              const results = await Promise.all(jobs);
              for (const r of results) {
                for (const item of r.results) blobs[item.idx] = item.bytes;
              }
            }
          }
        } else {
          for (let idx = 0; idx < meta.metalBlobs.length; idx++) {
            const [offset, compLen, rawLen, flags] = meta.metalBlobs[idx];
            if (rawLen === 0) {
              blobs[idx] = new Uint8Array(0);
              continue;
            }
            const buf = readBlob(offset, compLen);
            blobs[idx] = (flags & FLAG_LZ4) ? lz4Decompress(buf, rawLen) : buf;
          }
        }
      } finally {
        handle.close();
      }
    }
    const input = blobs[meta.inputBlobIdx] || new Uint8Array(0);
    await gpu.restoreState(meta.metalState, (idx) => {
      if (idx < 0 || idx >= blobs.length) throw Error('Invalid Metal blob index ' + idx);
      return blobs[idx];
    });

    const snapshot = {
      version: h.version ?? 1,
      fingerprint: h.fingerprint,
      cpus: h.cpus,
      memory64: !!h.memory64,
      memory,
      freeBytes: h.freeBytes ?? 0,
      monotonicMs: h.monotonicMs ?? 0,
      consoleSize: h.consoleSize ?? 0,
      input,
      disks: h.disks ?? [],
      devices: h.devices ?? {},
      ...(h.ttys ? { ttys: h.ttys } : {}),
    };

    const diskStates = h.disks ?? [];

    return {
      snapshot,
      diskStates,
      cpus: meta.cpus,
      memoryMiB: meta.memoryMiB,
      online: !!meta.online,
      incremental: !!meta.incremental,
      totalBytes: meta.totalBytes,
      uncompressedBytes: meta.uncompressedBytes || 0,
      loadedMs: Math.round(performance.now() - t0),
    };
  } finally {
    releaseWorkerPool();
  }
}
