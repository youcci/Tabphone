// SPDX-License-Identifier: AGPL-3.0-only
// Persistent local OPFS overlay for dirty 4 KiB data.img pages (Tabphone v9).
// Keeps installed iOS apps, settings, Notes, and user files across fresh browser
// sessions without mutating the user's original data.img file on disk.
//
// Format in OPFS directory `tabphone-v9-data-overlay`:
//   pages.bin : stream of 20-byte headers + LZ4-compressed (or raw) 4 KiB pages
//               [u32 pageIdxLo, u32 pageIdxHi, u32 rawLen, u32 flags, u32 compLen]
//   meta.json : atomic commit marker with stamp, pageCount, storedBytes, logBytes.

import { initLz4Wasm, lz4Compress, lz4Decompress } from './lz4.mjs';
import { stampMatches } from './opfs-checkpoint.mjs';

const DIR_NAME = 'tabphone-v9-data-overlay';
const PAGES_NAME = 'pages.bin';
const META_NAME = 'meta.json';
const FORMAT_VERSION = 1;
const PAGE_SIZE = 4096;
const FLAG_LZ4 = 1;
const RECORD_HDR = 20;

export function hashPage64(bytes) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1 ^ bytes.byteLength;
  const n = bytes.byteLength;
  let i = 0;
  if (n >= 4) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, n);
    for (; i + 4 <= n; i += 4) {
      const w = dv.getUint32(i, true);
      h1 = Math.imul(h1 ^ w, 0x01000193);
      h2 = Math.imul(h2 ^ (w >>> 13) ^ w, 0x85ebca6b);
    }
  }
  for (; i < n; i++) {
    const b = bytes[i];
    h1 = Math.imul(h1 ^ b, 0x01000193);
    h2 = Math.imul(h2 ^ b, 0x85ebca6b);
  }
  h1 ^= h1 >>> 16;
  h2 ^= h2 >>> 16;
  return (BigInt(h1 >>> 0) << 32n) | BigInt(h2 >>> 0);
}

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

async function getRootDir(opfsRoot) {
  if (opfsRoot) return opfsRoot;
  if (!globalThis.navigator?.storage?.getDirectory) return null;
  return navigator.storage.getDirectory();
}

function writeSyncAll(handle, bytes, at) {
  if (!bytes.byteLength) return at;
  const w = handle.write(bytes, { at });
  if (w !== bytes.byteLength) throw Error('Short OPFS overlay write');
  return at + w;
}

function readSyncExact(handle, len, at = 0) {
  const out = new Uint8Array(len);
  let off = 0;
  while (off < len) {
    const r = handle.read(out.subarray(off), { at: at + off });
    if (r <= 0) throw Error('Truncated OPFS overlay file');
    off += r;
  }
  return out;
}

async function readMeta(dir) {
  try {
    const h = await dir.getFileHandle(META_NAME, { create: false });
    const file = await h.getFile();
    return JSON.parse(await file.text());
  } catch {
    return null;
  }
}

async function writeMeta(dir, meta) {
  const bytes = new TextEncoder().encode(JSON.stringify(meta));
  const h = await dir.getFileHandle(META_NAME, { create: true });
  if (typeof h.createSyncAccessHandle === 'function') {
    const sync = await h.createSyncAccessHandle();
    try {
      sync.truncate(0);
      writeSyncAll(sync, bytes, 0);
      sync.flush();
    } finally {
      sync.close();
    }
  } else {
    const ws = await h.createWritable();
    await ws.write(bytes);
    await ws.close();
  }
}

function encodePageRecords(entries, hashTable, scratch) {
  const parts = [];
  let total = 0;
  for (const [pageIdx, bytes] of entries) {
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > PAGE_SIZE) continue;
    const rawLen = bytes.byteLength;
    const comp = rawLen >= 64 ? lz4Compress(bytes, hashTable, scratch, rawLen - 16) : null;
    const payload = comp ? comp.slice() : bytes;
    const rec = new Uint8Array(RECORD_HDR + payload.byteLength);
    const dv = new DataView(rec.buffer);
    const lo = pageIdx >>> 0;
    const hi = Math.floor(pageIdx / 4294967296) >>> 0;
    dv.setUint32(0, lo, true);
    dv.setUint32(4, hi, true);
    dv.setUint32(8, rawLen, true);
    dv.setUint32(12, comp ? FLAG_LZ4 : 0, true);
    dv.setUint32(16, payload.byteLength, true);
    rec.set(payload, RECORD_HDR);
    parts.push(rec);
    total += rec.byteLength;
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

export async function inspectOpfsOverlay(stamp = null, opfsRoot = null) {
  try {
    const root = await getRootDir(opfsRoot);
    if (!root) return null;
    const dir = await root.getDirectoryHandle(DIR_NAME, { create: false });
    const meta = await readMeta(dir);
    if (meta?.version !== FORMAT_VERSION || !meta.stamp) return null;
    return {
      valid: true,
      matchesStamp: stamp ? stampMatches(meta.stamp, stamp) : true,
      pageCount: meta.pageCount || 0,
      rawBytes: meta.rawBytes || 0,
      storedBytes: meta.storedBytes || 0,
      logBytes: meta.logBytes || 0,
      updatedAt: meta.updatedAt || 0,
      stamp: meta.stamp,
    };
  } catch {
    return null;
  }
}

export async function clearOpfsOverlay(opfsRoot = null) {
  try {
    const root = await getRootDir(opfsRoot);
    if (!root) return false;
    await root.removeEntry(DIR_NAME, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

export async function loadOpfsOverlay({ disks, stamp, opfsRoot = null }) {
  const t0 = performance.now();
  const root = await getRootDir(opfsRoot);
  if (!root) return { loaded: false, pages: 0, storedBytes: 0, ms: 0 };
  let dir;
  try {
    dir = await root.getDirectoryHandle(DIR_NAME, { create: false });
  } catch {
    return { loaded: false, pages: 0, storedBytes: 0, ms: 0 };
  }
  const meta = await readMeta(dir);
  if (meta?.version !== FORMAT_VERSION || !stampMatches(meta.stamp, stamp)) {
    return { loaded: false, pages: 0, storedBytes: 0, ms: 0, mismatch: !!meta };
  }
  if (!meta.logBytes || !meta.pageCount) {
    return { loaded: true, pages: 0, storedBytes: 0, ms: Math.round(performance.now() - t0) };
  }
  await ensureLz4();
  const fileHandle = await dir.getFileHandle(PAGES_NAME, { create: false });
  let rawBuf;
  if (typeof fileHandle.createSyncAccessHandle === 'function') {
    const sync = await fileHandle.createSyncAccessHandle();
    try {
      const len = Math.min(meta.logBytes, sync.getSize());
      rawBuf = readSyncExact(sync, len, 0);
    } finally {
      sync.close();
    }
  } else {
    const f = await fileHandle.getFile();
    rawBuf = new Uint8Array(await f.slice(0, meta.logBytes).arrayBuffer());
  }

  const dv = new DataView(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);
  const layer = disks.layers[2];
  let pos = 0;
  let records = 0;
  while (pos + RECORD_HDR <= rawBuf.byteLength) {
    const lo = dv.getUint32(pos, true);
    const hi = dv.getUint32(pos + 4, true);
    const rawLen = dv.getUint32(pos + 8, true);
    const flags = dv.getUint32(pos + 12, true);
    const compLen = dv.getUint32(pos + 16, true);
    pos += RECORD_HDR;
    if (rawLen === 0 || rawLen > PAGE_SIZE || compLen > PAGE_SIZE + 64 || pos + compLen > rawBuf.byteLength) {
      throw Error('Corrupted OPFS data overlay record');
    }
    const pageIdx = hi * 4294967296 + lo;
    const payload = rawBuf.subarray(pos, pos + compLen);
    const pageBytes = new Uint8Array(PAGE_SIZE);
    if (flags & FLAG_LZ4) {
      lz4Decompress(payload, rawLen, pageBytes);
    } else {
      pageBytes.set(payload, 0);
    }
    layer.set(pageIdx, pageBytes);
    pos += compLen;
    records++;
  }
  return {
    loaded: true,
    pages: layer.size,
    records,
    storedBytes: rawBuf.byteLength,
    ms: Math.round(performance.now() - t0),
  };
}

/**
 * Creates a live incremental dirty-page flusher for LocalDisks disk 2 (data.img).
 * Tracks written page indices via disks.onWrite and appends only newly dirtied
 * pages (LZ4-compressed) on each flush(), automatically compacting when overwrite
 * churn exceeds 2x live page size.
 */
export function createOpfsOverlayTracker({ disks, stamp, opfsRoot = null, onFlush = null }) {
  const dirty = new Set();
  const lastFlushedHash = new Map();
  const hashTable = new Int32Array(1 << 14);
  const scratch = new Uint8Array(PAGE_SIZE + 256);
  let logBytes = 0;
  let storedLiveEstimate = 0;
  let initialized = false;
  let flushing = null;
  let enabled = true;
  let totalFlushedPages = 0;
  let totalDedupedPages = 0;
  let totalFlushes = 0;

  const prevOnWrite = disks.onWrite;
  disks.onWrite = (id, index) => {
    if (prevOnWrite) prevOnWrite(id, index);
    if (enabled && id === 2) dirty.add(index);
  };

  async function doFlush(forceCompact = false, maxPages = Infinity, opts = {}) {
    if (!enabled) return { flushed: 0, deduped: 0, pages: disks.layers[2].size, storedBytes: logBytes };
    const layer = disks.layers[2];
    const compactRatio = opts.compactRatio ?? 3;
    const minCompactBytes = opts.minCompactBytes ?? (8 * 1024 * 1024);
    const minFloor = Math.min(minCompactBytes, 2 * 1024 * 1024);
    const bloatedCompact = !Number.isFinite(maxPages) &&
      logBytes > minCompactBytes &&
      logBytes > Math.max(storedLiveEstimate, minFloor) * compactRatio;
    if (!forceCompact && !bloatedCompact && dirty.size === 0 && initialized) {
      return { flushed: 0, deduped: 0, pages: layer.size, storedBytes: logBytes };
    }
    const root = await getRootDir(opfsRoot);
    if (!root) return { flushed: 0, deduped: 0, pages: layer.size, storedBytes: logBytes };
    await ensureLz4();
    const dir = await root.getDirectoryHandle(DIR_NAME, { create: true });

    if (!initialized) {
      const existing = await readMeta(dir);
      if (existing?.version === FORMAT_VERSION && stampMatches(existing.stamp, stamp)) {
        logBytes = existing.logBytes || 0;
        storedLiveEstimate = existing.storedBytes || logBytes;
        for (const [idx, bytes] of layer.entries()) {
          if (!dirty.has(idx) && bytes) lastFlushedHash.set(idx, hashPage64(bytes));
        }
      } else {
        logBytes = 0;
        storedLiveEstimate = 0;
        lastFlushedHash.clear();
        forceCompact = true;
      }
      initialized = true;
    }

    let toWriteIdx;
    if (!forceCompact && Number.isFinite(maxPages) && dirty.size > maxPages) {
      toWriteIdx = [];
      for (const idx of dirty) {
        toWriteIdx.push(idx);
        dirty.delete(idx);
        if (toWriteIdx.length >= maxPages) break;
      }
    } else {
      toWriteIdx = Array.from(dirty);
      dirty.clear();
    }
    const shouldCompact = forceCompact || (!Number.isFinite(maxPages) &&
      logBytes > minCompactBytes &&
      logBytes > Math.max(storedLiveEstimate, minFloor) * compactRatio);
    if (!shouldCompact && toWriteIdx.length === 0) {
      return { flushed: 0, deduped: 0, pages: layer.size, storedBytes: logBytes };
    }

    const fileHandle = await dir.getFileHandle(PAGES_NAME, { create: true });
    let flushedCount = 0;
    let dedupedCount = 0;
    const t0 = performance.now();

    if (shouldCompact) {
      const allEntries = Array.from(layer.entries());
      const encoded = encodePageRecords(allEntries, hashTable, scratch);
      if (typeof fileHandle.createSyncAccessHandle === 'function') {
        const sync = await fileHandle.createSyncAccessHandle();
        try {
          sync.truncate(0);
          writeSyncAll(sync, encoded, 0);
          sync.flush();
        } finally {
          sync.close();
        }
      } else {
        const ws = await fileHandle.createWritable();
        await ws.write(encoded);
        await ws.close();
      }
      lastFlushedHash.clear();
      for (const [idx, bytes] of allEntries) {
        if (bytes) lastFlushedHash.set(idx, hashPage64(bytes));
      }
      logBytes = encoded.byteLength;
      storedLiveEstimate = encoded.byteLength;
      flushedCount = allEntries.length;
    } else {
      const entries = [];
      const nextHashes = [];
      for (const idx of toWriteIdx) {
        const bytes = layer.get(idx);
        if (!bytes) continue;
        const h = hashPage64(bytes);
        if (lastFlushedHash.get(idx) === h) {
          dedupedCount++;
          continue;
        }
        entries.push([idx, bytes]);
        nextHashes.push([idx, h]);
      }
      totalDedupedPages += dedupedCount;
      if (!entries.length) {
        return { flushed: 0, deduped: dedupedCount, pages: layer.size, storedBytes: logBytes, ms: Math.round(performance.now() - t0) };
      }
      const encoded = encodePageRecords(entries, hashTable, scratch);
      if (typeof fileHandle.createSyncAccessHandle === 'function') {
        const sync = await fileHandle.createSyncAccessHandle();
        try {
          const at = Math.min(logBytes, sync.getSize());
          writeSyncAll(sync, encoded, at);
          sync.flush();
          logBytes = at + encoded.byteLength;
        } finally {
          sync.close();
        }
      } else {
        const f = await fileHandle.getFile();
        const prev = new Uint8Array(await f.slice(0, logBytes).arrayBuffer());
        const combined = new Uint8Array(prev.byteLength + encoded.byteLength);
        combined.set(prev, 0);
        combined.set(encoded, prev.byteLength);
        const ws = await fileHandle.createWritable();
        await ws.write(combined);
        await ws.close();
        logBytes = combined.byteLength;
      }
      let newPages = 0;
      for (const [idx, h] of nextHashes) {
        if (!lastFlushedHash.has(idx)) newPages++;
        lastFlushedHash.set(idx, h);
      }
      if (newPages > 0) {
        storedLiveEstimate += Math.round(encoded.byteLength * (newPages / nextHashes.length));
      }
      storedLiveEstimate = Math.min(logBytes, storedLiveEstimate);
      flushedCount = entries.length;
    }

    const meta = {
      version: FORMAT_VERSION,
      stamp: {
        rootSize: Number(stamp.rootSize || 0),
        rootMtime: Number(stamp.rootMtime || 0),
        dataSize: Number(stamp.dataSize || 0),
        dataMtime: Number(stamp.dataMtime || 0),
      },
      updatedAt: Date.now(),
      pageCount: layer.size,
      rawBytes: layer.size * PAGE_SIZE,
      storedBytes: Math.min(logBytes, storedLiveEstimate || logBytes),
      logBytes,
    };
    await writeMeta(dir, meta);

    totalFlushedPages += flushedCount;
    totalFlushes++;
    const result = {
      flushed: flushedCount,
      deduped: dedupedCount,
      compacted: shouldCompact,
      pages: layer.size,
      rawBytes: meta.rawBytes,
      storedBytes: meta.storedBytes,
      logBytes,
      ms: Math.round(performance.now() - t0),
    };
    if (onFlush) onFlush(result);
    return result;
  }

  return {
    markDirty(index) {
      if (enabled) dirty.add(index);
    },
    markAllDirty() {
      if (!enabled) return;
      for (const idx of disks.layers[2].keys()) dirty.add(idx);
    },
    pendingCount() {
      return dirty.size;
    },
    stats() {
      return {
        enabled,
        pages: disks.layers[2].size,
        pending: dirty.size,
        logBytes,
        totalFlushedPages,
        totalDedupedPages,
        totalFlushes,
      };
    },
    async flush(forceCompact = false, maxPages = Infinity, opts = {}) {
      if (flushing) {
        await flushing;
        if (!forceCompact && dirty.size === 0) return { flushed: 0, deduped: 0, pages: disks.layers[2].size, storedBytes: logBytes };
      }
      flushing = doFlush(forceCompact, maxPages, opts);
      try {
        return await flushing;
      } finally {
        flushing = null;
      }
    },
    async reset() {
      enabled = false;
      dirty.clear();
      lastFlushedHash.clear();
      if (flushing) {
        try { await flushing; } catch {}
      }
      logBytes = 0;
      storedLiveEstimate = 0;
      initialized = false;
      return clearOpfsOverlay(opfsRoot);
    },
    dispose() {
      enabled = false;
      disks.onWrite = prevOnWrite;
    },
  };
}
