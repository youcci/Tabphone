// SPDX-License-Identifier: AGPL-3.0-only
// Crash-safe local OPFS FileSystemSyncAccessHandle hot-extent disk cache.
// Stores immutable 128 KiB base-image chunks (with 8 x 16 KiB sub-block valid
// bitmasks) in a per-worker sharded OPFS file validated against exact file
// stamps (size + lastModified) for rootfs.img and data.img.

export const OPFS_MAGIC = 0x54504f43; // "TPOC"
export const OPFS_VERSION = 4;
export const OPFS_CHUNK = 128 * 1024;
export const OPFS_SUB = 16 * 1024;
export const OPFS_HEADER_BYTES = 4096;

function makeTag(diskId, chunkIdx) {
  return (((diskId & 3) << 28) | (chunkIdx & 0x0fffffff)) >>> 0;
}

export class OpfsDiskCache {
  constructor(handle, { numSlots, workerId, numWorkers, stamp }) {
    this.handle = handle;
    this.numSlots = numSlots;
    this.workerId = workerId;
    this.numWorkers = numWorkers;
    this.stamp = stamp;
    this.metaBytes = Math.ceil((numSlots * 8) / 4096) * 4096;
    this.dataBase = OPFS_HEADER_BYTES + this.metaBytes;
    this.meta = new Uint32Array(this.metaBytes >>> 2);
    this.metaView = new Uint8Array(this.meta.buffer);
    this.persistedTags = new Uint32Array(numSlots);
    this.tagToSlot = new Map();
    this.clockHand = 0;
    this.dirtyWrites = 0;
    this.dirtyMeta = false;
    this.warmEntries = 0;
    this.hits = 0;
    this.writes = 0;
    this.zero8 = new Uint8Array(8);
    this.scratch = new Uint8Array(OPFS_CHUNK);
    this._init();
  }

  _writeHeader() {
    const buf = new ArrayBuffer(OPFS_HEADER_BYTES);
    const u32 = new Uint32Array(buf);
    const f64 = new Float64Array(buf);
    u32[0] = OPFS_MAGIC;
    u32[1] = OPFS_VERSION;
    u32[2] = this.numSlots;
    u32[3] = this.clockHand >>> 0;
    f64[2] = Number(this.stamp.rootSize || 0);
    f64[3] = Number(this.stamp.rootMtime || 0);
    f64[4] = Number(this.stamp.dataSize || 0);
    f64[5] = Number(this.stamp.dataMtime || 0);
    u32[12] = this.workerId >>> 0;
    u32[13] = this.numWorkers >>> 0;
    this.handle.write(new Uint8Array(buf), { at: 0 });
  }

  _init() {
    const size = this.handle.getSize();
    let valid = false;
    if (size >= this.dataBase) {
      const hdr = new ArrayBuffer(OPFS_HEADER_BYTES);
      const n = this.handle.read(new Uint8Array(hdr), { at: 0 });
      if (n === OPFS_HEADER_BYTES) {
        const u32 = new Uint32Array(hdr);
        const f64 = new Float64Array(hdr);
        valid =
          u32[0] === OPFS_MAGIC &&
          u32[1] === OPFS_VERSION &&
          u32[2] === this.numSlots &&
          u32[12] === (this.workerId >>> 0) &&
          u32[13] === (this.numWorkers >>> 0) &&
          f64[2] === Number(this.stamp.rootSize || 0) &&
          f64[3] === Number(this.stamp.rootMtime || 0) &&
          f64[4] === Number(this.stamp.dataSize || 0) &&
          f64[5] === Number(this.stamp.dataMtime || 0);
        if (valid) {
          this.clockHand = u32[3] % this.numSlots;
        }
      }
    }
    if (valid) {
      const m = this.handle.read(this.metaView, { at: OPFS_HEADER_BYTES });
      if (m === this.metaBytes) {
        for (let s = 0; s < this.numSlots; s++) {
          const tag = this.meta[s * 2];
          const mask = this.meta[s * 2 + 1] & 0xff;
          if (tag !== 0 && mask !== 0) {
            this.tagToSlot.set(tag, s);
            this.persistedTags[s] = tag;
            this.warmEntries++;
          } else {
            this.meta[s * 2] = 0;
            this.meta[s * 2 + 1] = 0;
          }
        }
        return;
      }
    }
    // Fresh or invalidated cache: reset metadata and write new header.
    this.meta.fill(0);
    this.persistedTags.fill(0);
    this.tagToSlot.clear();
    this.clockHand = 0;
    if (size > this.dataBase + this.numSlots * OPFS_CHUNK) {
      this.handle.truncate(this.dataBase);
    }
    this._writeHeader();
    this.handle.write(this.metaView, { at: OPFS_HEADER_BYTES });
    this.handle.flush();
  }

  _allocSlot(tag) {
    const existing = this.tagToSlot.get(tag);
    if (existing !== undefined) return existing;
    // Clock replacement: prefer empty slots, else second-chance clock sweep.
    for (let tries = 0; tries < this.numSlots * 2 + 1; tries++) {
      const s = this.clockHand;
      this.clockHand = (s + 1) % this.numSlots;
      const oldTag = this.meta[s * 2];
      if (oldTag === 0) {
        this.meta[s * 2] = tag;
        this.meta[s * 2 + 1] = 0;
        this.tagToSlot.set(tag, s);
        return s;
      }
      const flags = this.meta[s * 2 + 1];
      if ((flags & 0x100) !== 0) {
        this.meta[s * 2 + 1] = flags & ~0x100;
        continue;
      }
      // Evict slot s: invalidate persisted metadata entry BEFORE overwriting data
      // so a sudden crash can never serve new bytes under oldTag.
      this.tagToSlot.delete(oldTag);
      if (this.persistedTags[s] !== 0) {
        this.handle.write(this.zero8, { at: OPFS_HEADER_BYTES + s * 8 });
        this.persistedTags[s] = 0;
      }
      this.meta[s * 2] = tag;
      this.meta[s * 2 + 1] = 0;
      this.tagToSlot.set(tag, s);
      return s;
    }
    return -1;
  }

  // Try to satisfy a 16 KiB aligned small read completely from OPFS.
  readSmall(diskId, off, len, dst) {
    if (len !== OPFS_SUB || off % OPFS_SUB !== 0) return false;
    const chunkIdx = Math.floor(off / OPFS_CHUNK);
    const sub = Math.floor((off % OPFS_CHUNK) / OPFS_SUB);
    const tag = makeTag(diskId, chunkIdx);
    const slot = this.tagToSlot.get(tag);
    if (slot === undefined) return false;
    const flags = this.meta[slot * 2 + 1];
    if ((flags & (1 << sub)) === 0) return false;
    const view = this.scratch.subarray(0, len);
    const n = this.handle.read(view, {
      at: this.dataBase + slot * OPFS_CHUNK + sub * OPFS_SUB,
    });
    if (n !== len) return false;
    dst.set(view);
    this.meta[slot * 2 + 1] = flags | 0x100;
    this.hits++;
    return true;
  }

  // Store a full 16 KiB sub-block in OPFS.
  putSmall(diskId, off, src) {
    if (src.byteLength !== OPFS_SUB || off % OPFS_SUB !== 0) return;
    const chunkIdx = Math.floor(off / OPFS_CHUNK);
    const sub = Math.floor((off % OPFS_CHUNK) / OPFS_SUB);
    const tag = makeTag(diskId, chunkIdx);
    const slot = this._allocSlot(tag);
    if (slot < 0) return;
    const n = this.handle.write(src, {
      at: this.dataBase + slot * OPFS_CHUNK + sub * OPFS_SUB,
    });
    if (n !== OPFS_SUB) return;
    this.meta[slot * 2 + 1] = (this.meta[slot * 2 + 1] | (1 << sub) | 0x100) >>> 0;
    this.dirtyMeta = true;
    this.dirtyWrites++;
    this.writes++;
    if (this.dirtyWrites >= 256) this.flush(false);
  }

  // Read one full 128 KiB chunk from OPFS if all 8 sub-blocks are valid.
  readChunk(diskId, chunkIdx, dst) {
    if (dst.byteLength !== OPFS_CHUNK) return false;
    const tag = makeTag(diskId, chunkIdx);
    const slot = this.tagToSlot.get(tag);
    if (slot === undefined) return false;
    const flags = this.meta[slot * 2 + 1];
    if ((flags & 0xff) !== 0xff) return false;
    const n = this.handle.read(this.scratch, { at: this.dataBase + slot * OPFS_CHUNK });
    if (n !== OPFS_CHUNK) return false;
    dst.set(this.scratch);
    this.meta[slot * 2 + 1] = flags | 0x100;
    this.hits++;
    return true;
  }

  // Store one full 128 KiB chunk in OPFS.
  putChunk(diskId, chunkIdx, src) {
    if (src.byteLength !== OPFS_CHUNK) return;
    const tag = makeTag(diskId, chunkIdx);
    const slot = this._allocSlot(tag);
    if (slot < 0) return;
    const n = this.handle.write(src, { at: this.dataBase + slot * OPFS_CHUNK });
    if (n !== OPFS_CHUNK) return;
    this.meta[slot * 2 + 1] = 0x1ff;
    this.dirtyMeta = true;
    this.dirtyWrites++;
    this.writes++;
    if (this.dirtyWrites >= 256) this.flush(false);
  }

  flush(syncHandle = true) {
    if (!this.dirtyMeta) return;
    this._writeHeader();
    this.handle.write(this.metaView, { at: OPFS_HEADER_BYTES });
    for (let s = 0; s < this.numSlots; s++) {
      this.persistedTags[s] = this.meta[s * 2];
    }
    if (syncHandle) this.handle.flush();
    this.dirtyMeta = false;
    this.dirtyWrites = 0;
  }

  close() {
    try {
      this.flush(true);
    } finally {
      try {
        this.handle.close();
      } catch {}
    }
  }
}

export async function openOpfsDiskCache({ workerId, numWorkers, maxMiB, stamp }) {
  if (!maxMiB || maxMiB < 16 || !globalThis.navigator?.storage?.getDirectory) return null;
  try {
    const dir = await navigator.storage.getDirectory();
    const file = await dir.getFileHandle(`tabphone-v4-disk-cache-w${workerId}.bin`, { create: true });
    if (typeof file.createSyncAccessHandle !== 'function') return null;
    const handle = await file.createSyncAccessHandle();
    const numSlots = Math.max(64, Math.floor((maxMiB * 1024 * 1024) / OPFS_CHUNK));
    return new OpfsDiskCache(handle, { numSlots, workerId, numWorkers, stamp });
  } catch {
    return null;
  }
}
