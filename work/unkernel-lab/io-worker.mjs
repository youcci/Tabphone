// SPDX-License-Identifier: AGPL-3.0-only
// Dedicated disk reader worker for LAB_IO_POOL=1 with optional local OPFS
// FileSystemSyncAccessHandle hot-extent disk caching (Tabphone v4).
// Runs synchronous FileReaderSync / OPFS reads off CPU 0 and writes immutable
// base image chunks into a SharedArrayBuffer bounce pool drained via KernelPoller.

import { openOpfsDiskCache, OPFS_CHUNK, OPFS_SUB } from './opfs-disk-cache.mjs';

const CTRL_WORK = 0;
const CTRL_IDLE = 1;
const CTRL_SHUTDOWN = 2;
const CTRL_WORKER_WORK = 4;
const CTRL_OPFS_WARM = 12;
const SLOT_BASE = 16;
const SLOT_STRIDE = 8;
const DATA_OFF = 4096;
const SLOT_BYTES = 1024 * 1024;

const STATE_FREE = 0;
const STATE_QUEUED = 1;
const STATE_BUSY = 2;
const STATE_DONE = 3;
const STATE_ERROR = 4;

const IRQ_BLOCK_BIT = 1 << 3;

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
    stamp = null,
  },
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
      stamp,
    });
    if (workerId < 4) {
      Atomics.store(ctrl, CTRL_OPFS_WARM + workerId, cache ? 1 + cache.warmEntries : -1);
    }
  }

  const ownsChunk = (chunkIdx) => ((chunkIdx >>> 3) % numWorkers) === workerId;
  // Write-behind queue drained ONLY when no read slot is waiting for this worker,
  // so cold-boot OPFS writes never block or contend with FileReaderSync reads.
  const writeQueue = [];
  const WRITE_QUEUE_MAX = 64; // up to 8 MiB per worker buffered during bursts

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
    } catch {}
    return true;
  };

  try {
    while (Atomics.load(ctrl, CTRL_SHUTDOWN) === 0) {
      let claimed = -1;
      for (let s = 0; s < SLOTS; s++) {
        const base = SLOT_BASE + s * SLOT_STRIDE;
        if (Atomics.load(ctrl, base) !== STATE_QUEUED) continue;
        const target = ctrl[base + 6];
        if (target >= 0 && target !== workerId) continue;
        if (Atomics.compareExchange(ctrl, base, STATE_QUEUED, STATE_BUSY) === STATE_QUEUED) {
          claimed = s;
          break;
        }
      }
      if (claimed < 0) {
        // No queued read for this worker: drain one pending OPFS write before sleeping.
        if (drainOneWrite()) continue;
        const seen = Atomics.load(ctrl, wakeIdx);
        let found = false;
        for (let s = 0; s < SLOTS; s++) {
          const base = SLOT_BASE + s * SLOT_STRIDE;
          if (Atomics.load(ctrl, base) === STATE_QUEUED) {
            const target = ctrl[base + 6];
            if (target < 0 || target === workerId) {
              found = true;
              break;
            }
          }
        }
        if (!found && Atomics.load(ctrl, CTRL_SHUTDOWN) === 0) {
          const res = Atomics.wait(ctrl, wakeIdx, seen, 50);
          if (res === 'timed-out' && cache?.dirtyMeta) {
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
        if (!file) throw Error('Missing disk file ' + diskId);
        const dst = bounce.subarray(dstOff, dstOff + len);

        if (cache && len === OPFS_SUB && off % OPFS_SUB === 0 && ownsChunk(Math.floor(off / OPFS_CHUNK))) {
          if (cache.readSmall(diskId, off, len, dst)) {
            opfsHits = 1;
          } else {
            const src = new Uint8Array(reader.readAsArrayBuffer(file.slice(off, off + len)));
            if (src.byteLength !== len) throw Error('Short file read');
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
            // Coalesce contiguous cache misses into one FileReaderSync call.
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
            if (src.byteLength !== missLen) throw Error('Short file read');
            dst.set(src, missStart * OPFS_CHUNK);
            deferredWrites.push({ small: false, diskId, baseChunk, missStart, runEnd, src });
            if (includeTail) tailRead = true;
            if (hitAtBreak) j++;
          }
          if (rem > 0 && !tailRead) {
            const tailOff = off + fullChunks * OPFS_CHUNK;
            const tail = new Uint8Array(reader.readAsArrayBuffer(file.slice(tailOff, tailOff + rem)));
            if (tail.byteLength !== rem) throw Error('Short file read');
            dst.set(tail, fullChunks * OPFS_CHUNK);
          }
        } else {
          const buf = reader.readAsArrayBuffer(file.slice(off, off + len));
          const src = new Uint8Array(buf);
          if (src.byteLength !== len) throw Error('Short file read');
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

      // Wake CPU 0 immediately via shared wasm_host_irqs so kw_run exits at the
      // next block boundary (~microseconds) and kwblk_irq reaps via drain(true).
      if (irq) {
        Atomics.or(irq, 0, IRQ_BLOCK_BIT);
        Atomics.notify(irq, 0, 1);
      }
      // Dekker wakeup fallback when CPU 0 is idle in poll_oneoff.
      if (Atomics.load(ctrl, CTRL_IDLE) !== 0) {
        self.postMessage(claimed);
      }

      // Enqueue miss fills for idle-time write-behind into OPFS (bounded RAM).
      if (cache && deferredWrites.length) {
        for (const w of deferredWrites) {
          if (writeQueue.length < WRITE_QUEUE_MAX) writeQueue.push(w);
        }
      }
    }
    while (drainOneWrite()) {}
  } finally {
    cache?.close();
  }
};
