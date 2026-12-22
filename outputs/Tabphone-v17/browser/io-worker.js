// opfs-disk-cache.mjs
var OPFS_MAGIC = 1414549315;
var OPFS_VERSION = 4;
var OPFS_CHUNK = 128 * 1024;
var OPFS_SUB = 16 * 1024;
var OPFS_HEADER_BYTES = 4096;
function makeTag(diskId, chunkIdx) {
  return ((diskId & 3) << 28 | chunkIdx & 268435455) >>> 0;
}
var OpfsDiskCache = class {
  constructor(handle, { numSlots, workerId, numWorkers, stamp }) {
    this.handle = handle;
    this.numSlots = numSlots;
    this.workerId = workerId;
    this.numWorkers = numWorkers;
    this.stamp = stamp;
    this.metaBytes = Math.ceil(numSlots * 8 / 4096) * 4096;
    this.dataBase = OPFS_HEADER_BYTES + this.metaBytes;
    this.meta = new Uint32Array(this.metaBytes >>> 2);
    this.metaView = new Uint8Array(this.meta.buffer);
    this.persistedTags = new Uint32Array(numSlots);
    this.tagToSlot = /* @__PURE__ */ new Map();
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
        valid = u32[0] === OPFS_MAGIC && u32[1] === OPFS_VERSION && u32[2] === this.numSlots && u32[12] === this.workerId >>> 0 && u32[13] === this.numWorkers >>> 0 && f64[2] === Number(this.stamp.rootSize || 0) && f64[3] === Number(this.stamp.rootMtime || 0) && f64[4] === Number(this.stamp.dataSize || 0) && f64[5] === Number(this.stamp.dataMtime || 0);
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
          const mask = this.meta[s * 2 + 1] & 255;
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
    if (existing !== void 0) return existing;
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
      if ((flags & 256) !== 0) {
        this.meta[s * 2 + 1] = flags & ~256;
        continue;
      }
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
    const sub = Math.floor(off % OPFS_CHUNK / OPFS_SUB);
    const tag = makeTag(diskId, chunkIdx);
    const slot = this.tagToSlot.get(tag);
    if (slot === void 0) return false;
    const flags = this.meta[slot * 2 + 1];
    if ((flags & 1 << sub) === 0) return false;
    const view = this.scratch.subarray(0, len);
    const n = this.handle.read(view, {
      at: this.dataBase + slot * OPFS_CHUNK + sub * OPFS_SUB
    });
    if (n !== len) return false;
    dst.set(view);
    this.meta[slot * 2 + 1] = flags | 256;
    this.hits++;
    return true;
  }
  // Store a full 16 KiB sub-block in OPFS.
  putSmall(diskId, off, src) {
    if (src.byteLength !== OPFS_SUB || off % OPFS_SUB !== 0) return;
    const chunkIdx = Math.floor(off / OPFS_CHUNK);
    const sub = Math.floor(off % OPFS_CHUNK / OPFS_SUB);
    const tag = makeTag(diskId, chunkIdx);
    const slot = this._allocSlot(tag);
    if (slot < 0) return;
    const n = this.handle.write(src, {
      at: this.dataBase + slot * OPFS_CHUNK + sub * OPFS_SUB
    });
    if (n !== OPFS_SUB) return;
    this.meta[slot * 2 + 1] = (this.meta[slot * 2 + 1] | 1 << sub | 256) >>> 0;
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
    if (slot === void 0) return false;
    const flags = this.meta[slot * 2 + 1];
    if ((flags & 255) !== 255) return false;
    const n = this.handle.read(this.scratch, { at: this.dataBase + slot * OPFS_CHUNK });
    if (n !== OPFS_CHUNK) return false;
    dst.set(this.scratch);
    this.meta[slot * 2 + 1] = flags | 256;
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
    this.meta[slot * 2 + 1] = 511;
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
      } catch {
      }
    }
  }
};
async function openOpfsDiskCache({ workerId, numWorkers, maxMiB, stamp }) {
  if (!maxMiB || maxMiB < 16 || !globalThis.navigator?.storage?.getDirectory) return null;
  try {
    const dir = await navigator.storage.getDirectory();
    const file = await dir.getFileHandle(`tabphone-v4-disk-cache-w${workerId}.bin`, { create: true });
    if (typeof file.createSyncAccessHandle !== "function") return null;
    const handle = await file.createSyncAccessHandle();
    const numSlots = Math.max(64, Math.floor(maxMiB * 1024 * 1024 / OPFS_CHUNK));
    return new OpfsDiskCache(handle, { numSlots, workerId, numWorkers, stamp });
  } catch {
    return null;
  }
}

// io-worker.mjs
var CTRL_WORK = 0;
var CTRL_IDLE = 1;
var CTRL_SHUTDOWN = 2;
var CTRL_WORKER_WORK = 4;
var CTRL_OPFS_WARM = 12;
var SLOT_BASE = 16;
var SLOT_STRIDE = 8;
var DATA_OFF = 4096;
var SLOT_BYTES = 1024 * 1024;
var STATE_QUEUED = 1;
var STATE_BUSY = 2;
var STATE_DONE = 3;
var STATE_ERROR = 4;
var IRQ_BLOCK_BIT = 1 << 3;
self.onmessage = async ({
  data: {
    sab,
    files,
    slots = 32,
    irqBuf = null,
    irqAddr = -1,
    workerId = 0,
    numWorkers = 1,
    opfsCacheMiB = 0,
    stamp = null
  }
}) => {
  const SLOTS = slots;
  const ctrl = new Int32Array(sab, 0, DATA_OFF >> 2);
  const bounce = new Uint8Array(sab);
  const irq = irqBuf && irqAddr >= 0 ? new Int32Array(irqBuf, irqAddr, 1) : null;
  const reader = new FileReaderSync();
  const wakeIdx = opfsCacheMiB > 0 && workerId < 8 ? CTRL_WORKER_WORK + workerId : CTRL_WORK;
  let cache = null;
  if (opfsCacheMiB > 0 && stamp) {
    cache = await openOpfsDiskCache({
      workerId,
      numWorkers,
      maxMiB: opfsCacheMiB,
      stamp
    });
    if (workerId < 4) {
      Atomics.store(ctrl, CTRL_OPFS_WARM + workerId, cache ? 1 + cache.warmEntries : -1);
    }
  }
  const ownsChunk = (chunkIdx) => (chunkIdx >>> 3) % numWorkers === workerId;
  const writeQueue = [];
  const WRITE_QUEUE_MAX = 64;
  const drainOneWrite = () => {
    if (!cache || !writeQueue.length) return false;
    const w = writeQueue.shift();
    try {
      if (w.small) {
        cache.putSmall(w.diskId, w.off, w.src);
      } else {
        for (let k = w.missStart; k < w.runEnd; k++) {
          const ck = w.baseChunk + k;
          if (ownsChunk(ck)) {
            const rel = (k - w.missStart) * OPFS_CHUNK;
            cache.putChunk(w.diskId, ck, w.src.subarray(rel, rel + OPFS_CHUNK));
          }
        }
      }
    } catch {
    }
    return true;
  };
  try {
    while (Atomics.load(ctrl, CTRL_SHUTDOWN) === 0) {
      let claimed = -1;
      for (let s = 0; s < SLOTS; s++) {
        const base2 = SLOT_BASE + s * SLOT_STRIDE;
        if (Atomics.load(ctrl, base2) !== STATE_QUEUED) continue;
        const target = ctrl[base2 + 6];
        if (target >= 0 && target !== workerId) continue;
        if (Atomics.compareExchange(ctrl, base2, STATE_QUEUED, STATE_BUSY) === STATE_QUEUED) {
          claimed = s;
          break;
        }
      }
      if (claimed < 0) {
        if (drainOneWrite()) continue;
        const seen = Atomics.load(ctrl, wakeIdx);
        let found = false;
        for (let s = 0; s < SLOTS; s++) {
          const base2 = SLOT_BASE + s * SLOT_STRIDE;
          if (Atomics.load(ctrl, base2) === STATE_QUEUED) {
            const target = ctrl[base2 + 6];
            if (target < 0 || target === workerId) {
              found = true;
              break;
            }
          }
        }
        if (!found && Atomics.load(ctrl, CTRL_SHUTDOWN) === 0) {
          const res = Atomics.wait(ctrl, wakeIdx, seen, 50);
          if (res === "timed-out" && cache?.dirtyMeta) {
            cache.flush(false);
          }
        }
        continue;
      }
      const base = SLOT_BASE + claimed * SLOT_STRIDE;
      const diskId = ctrl[base + 1];
      const off = (ctrl[base + 2] >>> 0) + (ctrl[base + 3] >>> 0) * 4294967296;
      const len = ctrl[base + 4] >>> 0;
      const file = files[diskId];
      const dstOff = DATA_OFF + claimed * SLOT_BYTES;
      let opfsHits = 0;
      const deferredWrites = [];
      try {
        if (!file) throw Error("Missing disk file " + diskId);
        const dst = bounce.subarray(dstOff, dstOff + len);
        if (cache && len === OPFS_SUB && off % OPFS_SUB === 0 && ownsChunk(Math.floor(off / OPFS_CHUNK))) {
          if (cache.readSmall(diskId, off, len, dst)) {
            opfsHits = 1;
          } else {
            const src = new Uint8Array(reader.readAsArrayBuffer(file.slice(off, off + len)));
            if (src.byteLength !== len) throw Error("Short file read");
            dst.set(src);
            deferredWrites.push({ small: true, diskId, off, src });
          }
        } else if (cache && off % OPFS_CHUNK === 0 && len >= OPFS_CHUNK) {
          const baseChunk = Math.floor(off / OPFS_CHUNK);
          const fullChunks = Math.floor(len / OPFS_CHUNK);
          const rem = len - fullChunks * OPFS_CHUNK;
          let tailRead = false;
          let j = 0;
          while (j < fullChunks) {
            const ci = baseChunk + j;
            if (ownsChunk(ci) && cache.readChunk(diskId, ci, dst.subarray(j * OPFS_CHUNK, (j + 1) * OPFS_CHUNK))) {
              opfsHits++;
              j++;
              continue;
            }
            const missStart = j;
            j++;
            let hitAtBreak = false;
            while (j < fullChunks) {
              const cj = baseChunk + j;
              if (ownsChunk(cj) && cache.readChunk(diskId, cj, dst.subarray(j * OPFS_CHUNK, (j + 1) * OPFS_CHUNK))) {
                opfsHits++;
                hitAtBreak = true;
                break;
              }
              j++;
            }
            const runEnd = j;
            const includeTail = !hitAtBreak && runEnd === fullChunks && rem > 0;
            const missOff = off + missStart * OPFS_CHUNK;
            const missLen = (runEnd - missStart) * OPFS_CHUNK + (includeTail ? rem : 0);
            const src = new Uint8Array(reader.readAsArrayBuffer(file.slice(missOff, missOff + missLen)));
            if (src.byteLength !== missLen) throw Error("Short file read");
            dst.set(src, missStart * OPFS_CHUNK);
            deferredWrites.push({ small: false, diskId, baseChunk, missStart, runEnd, src });
            if (includeTail) tailRead = true;
            if (hitAtBreak) j++;
          }
          if (rem > 0 && !tailRead) {
            const tailOff = off + fullChunks * OPFS_CHUNK;
            const tail = new Uint8Array(reader.readAsArrayBuffer(file.slice(tailOff, tailOff + rem)));
            if (tail.byteLength !== rem) throw Error("Short file read");
            dst.set(tail, fullChunks * OPFS_CHUNK);
          }
        } else {
          const buf = reader.readAsArrayBuffer(file.slice(off, off + len));
          const src = new Uint8Array(buf);
          if (src.byteLength !== len) throw Error("Short file read");
          dst.set(src);
        }
        ctrl[base + 5] = len;
        ctrl[base + 7] = opfsHits;
        Atomics.store(ctrl, base, STATE_DONE);
      } catch {
        ctrl[base + 5] = 0;
        ctrl[base + 7] = 0;
        Atomics.store(ctrl, base, STATE_ERROR);
      }
      if (irq) {
        Atomics.or(irq, 0, IRQ_BLOCK_BIT);
        Atomics.notify(irq, 0, 1);
      }
      if (Atomics.load(ctrl, CTRL_IDLE) !== 0) {
        self.postMessage(claimed);
      }
      if (cache && deferredWrites.length) {
        for (const w of deferredWrites) {
          if (writeQueue.length < WRITE_QUEUE_MAX) writeQueue.push(w);
        }
      }
    }
    while (drainOneWrite()) {
    }
  } finally {
    cache?.close();
  }
};
