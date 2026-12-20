// SPDX-License-Identifier: AGPL-3.0-only
// Persistent local OPFS AIR->WGSL shader translation cache for Tabphone v5.
// Preloads saved translations synchronously at worker startup into an in-memory
// Map so metal-pipeline.mjs:compile() stays 100% synchronous with ~0.01 ms hits,
// and appends new translations to local browser OPFS (never exported or shared).

const DIR_NAME = 'tabphone-v5-shader-cache';
const META_NAME = 'meta.json';
const LOG_NAME = 'cache.bin';
const FORMAT_VERSION = 1;
const RECORD_MAGIC = 0x54505331; // 'TPS1'
const MAX_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_ENTRIES = 1024;

const enc = new TextEncoder();
const dec = new TextDecoder();

export function hashBytes(bytes) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1 ^ bytes.byteLength;
  let i = 0;
  const n = bytes.byteLength;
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
  return (h1 >>> 0).toString(16).padStart(8, '0') +
    (h2 >>> 0).toString(16).padStart(8, '0') +
    ':' + n.toString(16);
}

async function getRootDir(opfsRoot) {
  if (opfsRoot) return opfsRoot;
  if (!globalThis.navigator?.storage?.getDirectory) return null;
  return navigator.storage.getDirectory();
}

export async function clearOpfsShaderCache(opfsRoot = null) {
  try {
    const root = await getRootDir(opfsRoot);
    if (!root) return false;
    await root.removeEntry(DIR_NAME, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

export async function openOpfsShaderCache({
  compilerBytes,
  opfsRoot = null,
  maxBytes = MAX_CACHE_BYTES,
} = {}) {
  if (!compilerBytes?.byteLength) return null;
  const root = await getRootDir(opfsRoot);
  if (!root) return null;

  const compilerDigest = hashBytes(compilerBytes);
  const map = new Map();
  let handle = null;
  let writePos = 0;
  let loaded = 0;
  let hits = 0;
  let misses = 0;
  let saved = 0;
  let disabled = false;
  let dirty = false;
  const pendingWrites = [];

  try {
    const dir = await root.getDirectoryHandle(DIR_NAME, { create: true });
    let match = false;
    try {
      const mh = await dir.getFileHandle(META_NAME, { create: false });
      const meta = JSON.parse(await (await mh.getFile()).text());
      match = meta?.version === FORMAT_VERSION && meta?.compilerDigest === compilerDigest;
    } catch {}

    const logFile = await dir.getFileHandle(LOG_NAME, { create: true });
    if (typeof logFile.createSyncAccessHandle !== 'function') return null;
    handle = await logFile.createSyncAccessHandle();

    if (!match) {
      handle.truncate(0);
      handle.flush();
      const metaFile = await dir.getFileHandle(META_NAME, { create: true });
      const mh = await metaFile.createSyncAccessHandle();
      try {
        const bytes = enc.encode(JSON.stringify({ version: FORMAT_VERSION, compilerDigest }));
        mh.truncate(0);
        mh.write(bytes, { at: 0 });
        mh.flush();
      } finally {
        mh.close();
      }
      writePos = 0;
    } else {
      const size = handle.getSize();
      if (size > 0 && size <= maxBytes) {
        const buf = new Uint8Array(size);
        const got = handle.read(buf, { at: 0 });
        const dv = new DataView(buf.buffer, buf.byteOffset, got);
        let pos = 0;
        while (pos + 24 <= got) {
          const magic = dv.getUint32(pos, true);
          const keyLen = dv.getUint32(pos + 4, true);
          const codeLen = dv.getUint32(pos + 8, true);
          const flags = dv.getUint32(pos + 12, true);
          const resources = dv.getUint32(pos + 16, true);
          const slotsLen = dv.getUint32(pos + 20, true);
          const recLen = 24 + keyLen + codeLen + slotsLen * 4;
          if (
            magic !== RECORD_MAGIC ||
            keyLen === 0 || keyLen > 1024 ||
            codeLen === 0 || codeLen > 262144 ||
            slotsLen > 32 ||
            pos + recLen > got
          ) {
            break;
          }
          const key = dec.decode(buf.subarray(pos + 24, pos + 24 + keyLen));
          const code = dec.decode(buf.subarray(pos + 24 + keyLen, pos + 24 + keyLen + codeLen));
          const stage = { code, textured: !!(flags & 1), resources };
          if (slotsLen > 0) {
            const slotOff = pos + 24 + keyLen + codeLen;
            const slots = new Array(slotsLen);
            for (let i = 0; i < slotsLen; i++) slots[i] = dv.getUint32(slotOff + i * 4, true);
            stage.mapSlots = slots;
          }
          map.set(key, stage);
          loaded++;
          pos += recLen;
        }
        writePos = pos;
        if (pos < got) handle.truncate(pos);
      } else if (size > maxBytes) {
        handle.truncate(0);
        writePos = 0;
      }
    }
  } catch {
    try { handle?.close(); } catch {}
    return null;
  }

  return {
    compilerDigest,
    hashBytes,
    get(key) {
      const hit = map.get(key);
      if (hit) {
        hits++;
        return hit;
      }
      misses++;
      return undefined;
    },
    put(key, stage) {
      if (!key || !stage?.code || map.has(key) || map.size >= MAX_ENTRIES) return false;
      map.set(key, stage);
      if (disabled || !handle) return false;
      const keyBytes = enc.encode(key);
      const codeBytes = enc.encode(stage.code);
      const slots = Array.isArray(stage.mapSlots) ? stage.mapSlots : null;
      const slotsLen = slots ? slots.length : 0;
      const recLen = 24 + keyBytes.byteLength + codeBytes.byteLength + slotsLen * 4;
      if (writePos + recLen > maxBytes) return false;
      const rec = new Uint8Array(recLen);
      const dv = new DataView(rec.buffer);
      dv.setUint32(0, RECORD_MAGIC, true);
      dv.setUint32(4, keyBytes.byteLength, true);
      dv.setUint32(8, codeBytes.byteLength, true);
      dv.setUint32(12, stage.textured ? 1 : 0, true);
      dv.setUint32(16, stage.resources >>> 0, true);
      dv.setUint32(20, slotsLen, true);
      rec.set(keyBytes, 24);
      rec.set(codeBytes, 24 + keyBytes.byteLength);
      if (slotsLen > 0) {
        const slotOff = 24 + keyBytes.byteLength + codeBytes.byteLength;
        for (let i = 0; i < slotsLen; i++) dv.setUint32(slotOff + i * 4, slots[i] >>> 0, true);
      }
      pendingWrites.push(rec);
      dirty = true;
      return true;
    },
    flush(maxBatch = Infinity) {
      if (!handle || disabled || (!pendingWrites.length && !dirty)) return 0;
      let writtenCount = 0;
      try {
        while (pendingWrites.length && writtenCount < maxBatch) {
          const rec = pendingWrites[0];
          if (writePos + rec.byteLength > maxBytes) {
            pendingWrites.length = 0;
            break;
          }
          const written = handle.write(rec, { at: writePos });
          if (written !== rec.byteLength) {
            disabled = true;
            pendingWrites.length = 0;
            return writtenCount;
          }
          pendingWrites.shift();
          writePos += rec.byteLength;
          saved++;
          writtenCount++;
        }
        if (!pendingWrites.length && dirty) {
          handle.flush();
          dirty = false;
        }
      } catch {
        disabled = true;
        pendingWrites.length = 0;
      }
      return writtenCount;
    },
    close() {
      this.flush(Infinity);
      try { handle?.close(); } catch {}
      handle = null;
    },
    stats() {
      return { loaded, entries: map.size, hits, misses, saved, pending: pendingWrites.length, bytes: writePos };
    },
  };
}
