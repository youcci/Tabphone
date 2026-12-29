// SPDX-License-Identifier: AGPL-3.0-only
// Asynchronous multi-worker FileReaderSync disk pool drained via KernelPoller.
// Keeps CPU 0 unblocked during file reads, avoids 20 ms JSPI promise latency,
// and combines two-tier adaptive caching (16 KiB random / 128 KiB..1 MiB stream).

export const IO_CTRL_WORK = 0;
export const IO_CTRL_IDLE = 1;
export const IO_CTRL_SHUTDOWN = 2;
export const IO_CTRL_WORKER_WORK = 4;
export const IO_CTRL_OPFS_WARM = 12;
export const IO_SLOT_BASE = 16;
export const IO_SLOT_STRIDE = 8;
export const IO_SLOTS = 32;
export const IO_DATA_OFF = 4096;
export const IO_SLOT_BYTES = 1024 * 1024;

export const IO_STATE_FREE = 0;
export const IO_STATE_QUEUED = 1;
export const IO_STATE_BUSY = 2;
export const IO_STATE_DONE = 3;
export const IO_STATE_ERROR = 4;

const PAGE = 4096;
const SMALL = 16 * 1024;
const BIG = 128 * 1024;
const SMALL_LIMIT = 2048;
const SPEC_QUEUE_MAX = 8; // a guest that reads faster than this no longer needs the oldest read-ahead

export function createIoPool(disks, stats, options = {}) {
  const numWorkers = options.workers ?? 4;
  const adaptive = options.adaptive ?? true;
  const hybrid = options.hybrid ?? false;
  const hybridThresholdMs = options.hybridThresholdMs ?? 2.5;
  // LAB_IO_DEMAND_FIRST: a read that the guest waits for never carries read-ahead, and never queues behind any. What
  // the guest has not asked for starts only while this leaves a worker free.
  // shortcut: with opfsCacheMiB each MiB belongs to one worker, and a read may have to wait for the read-ahead that
  // this very worker is on. Pick read-ahead by its worker before that cache is turned on together with this.
  const demandFirst = options.demandFirst ?? false;
  const specLimit = demandFirst ? Math.max(1, numWorkers - 1) : 8;
  const demandQueue = []; // jobs that wait for a slot
  const specQueue = []; // read-ahead that waits for a worker: { id, ci, end, deferred }
  const opfsCacheMiB = options.opfsCacheMiB ?? 0;
  const bootManifest = options.bootManifest ?? null;
  const manifestQueue = bootManifest?.loadedChunks?.length ? [...bootManifest.loadedChunks] : [];
  let manifestPos = 0;
  const prefetchedKeys = new Set();
  const stamp = options.stamp ?? {
    rootSize: disks.files[1]?.size ?? 0,
    rootMtime: disks.files[1]?.lastModified ?? 0,
    dataSize: disks.files[2]?.size ?? 0,
    dataMtime: disks.files[2]?.lastModified ?? 0,
  };
  const sab = new SharedArrayBuffer(IO_DATA_OFF + IO_SLOTS * IO_SLOT_BYTES);
  const ctrl = new Int32Array(sab, 0, IO_DATA_OFF >> 2);
  const bounce = new Uint8Array(sab);
  let emaMs = 0;

  // Two-tier LRU caches for immutable base image bytes.
  const smallCache = new Map();
  const smallNext = new Map();
  const bigNext = new Map();
  let lastSmallKey = -1;
  let lastSmallBlock = null;

  const setSmall = (k, v) => {
    if (smallCache.has(k)) smallCache.delete(k);
    else if (smallCache.size >= SMALL_LIMIT) smallCache.delete(smallCache.keys().next().value);
    smallCache.set(k, v);
  };
  const setBig = (k, v) => {
    if (disks.cache.has(k)) disks.cache.delete(k);
    else if (disks.cache.size >= disks.cacheBlocks) disks.cache.delete(disks.cache.keys().next().value);
    disks.cache.set(k, v);
  };
  const track = (map, k, val) => {
    if (map.has(k)) map.delete(k);
    else if (map.size >= 64) map.delete(map.keys().next().value);
    map.set(k, val);
  };

  function lookupCachedPage(id, pageOffset) {
    const bigIndex = Math.floor(pageOffset / BIG);
    const bigKey = bigIndex * 4 + id;
    let block = disks.lastKey === bigKey ? disks.lastBlock : disks.cache.get(bigKey);
    if (block) {
      if (disks.lastKey !== bigKey) {
        setBig(bigKey, block);
        disks.lastKey = bigKey;
        disks.lastBlock = block;
      }
      const off = pageOffset % BIG;
      return block.subarray(off, off + PAGE);
    }
    if (adaptive) {
      const smallIndex = Math.floor(pageOffset / SMALL);
      const smallKey = smallIndex * 4 + id;
      let sblock = lastSmallKey === smallKey ? lastSmallBlock : smallCache.get(smallKey);
      if (sblock) {
        if (lastSmallKey !== smallKey) {
          setSmall(smallKey, sblock);
          lastSmallKey = smallKey;
          lastSmallBlock = sblock;
        }
        const off = pageOffset % SMALL;
        return sblock.subarray(off, off + PAGE);
      }
    }
    return null;
  }

  // Also keep synchronous fallback (disks.base) consistent with the two-tier caches.
  const origBase = disks.base.bind(disks);
  disks.base = (id, pos) => {
    if (id !== 1 && id !== 2) return origBase(id, pos);
    const hit = lookupCachedPage(id, pos);
    if (hit) return hit;
    if (adaptive) {
      const span = disks._ioSpan || 0;
      const smallIndex = Math.floor(pos / SMALL);
      const smallKey = smallIndex * 4 + id;
      const bigIndex = Math.floor(pos / BIG);
      const bigKey = bigIndex * 4 + id;
      if (span < 32768 && !bigNext.has(bigKey) && !smallNext.has(smallKey)) {
        track(smallNext, smallKey + 4, 1);
        const file = disks.files[id];
        const offset = smallIndex * SMALL;
        const sblock = disks.read(file.slice(offset, Math.min(file.size, offset + SMALL)));
        disks.bytesRead += sblock.length;
        stats.smallReads = (stats.smallReads || 0) + 1;
        setSmall(smallKey, sblock);
        lastSmallKey = smallKey;
        lastSmallBlock = sblock;
        const off = pos % SMALL;
        return sblock.subarray(off, off + PAGE);
      }
    }
    return origBase(id, pos);
  };

  // Active slot table & in-flight chunk coalescing map.
  // Key format: (isSmall ? -(index*4+id+1) : (index*4+id))
  const inflight = new Map();
  const activeSlots = new Array(IO_SLOTS).fill(null);
  let activeCount = 0;
  let closed = false;

  // Spawn dedicated FileReaderSync workers early; start their loops in
  // attachKernel() once kernel.memory and kernel.irqAddr are known (or on
  // first dispatch if used standalone in unit tests).
  const workers = [];
  const makeWorker = options.workerFactory || (() => new Worker(new URL('./io-worker.js', import.meta.url), { type: 'module' }));
  const files = { 1: disks.files[1], 2: disks.files[2] };
  let workersStarted = false;
  for (let i = 0; i < numWorkers; i++) {
    const w = makeWorker();
    w.onmessage = () => drain(false);
    workers.push(w);
  }
  function startWorkers(irqBuf, irqAddr) {
    if (workersStarted) return;
    workersStarted = true;
    for (let i = 0; i < workers.length; i++) {
      workers[i].postMessage({
        sab,
        files,
        slots: IO_SLOTS,
        irqBuf,
        irqAddr,
        workerId: i,
        numWorkers,
        opfsCacheMiB,
        stamp,
      });
    }
  }

  function opfsWarmCount() {
    if (!opfsCacheMiB) return 0;
    let total = 0;
    const n = Math.min(numWorkers, 4);
    for (let i = 0; i < n; i++) {
      const v = Atomics.load(ctrl, IO_CTRL_OPFS_WARM + i);
      if (v > 1) total += v - 1;
    }
    return total;
  }

  function allocSlot() {
    for (let s = 0; s < IO_SLOTS; s++) {
      if (activeSlots[s] === null && Atomics.load(ctrl, IO_SLOT_BASE + s * IO_SLOT_STRIDE) === IO_STATE_FREE) {
        return s;
      }
    }
    return -1;
  }

  function dispatchSlot(id, offset, len, isSmall, baseIndex, count, isSpec = false) {
    if (!workersStarted) startWorkers(null, -1);
    const slot = allocSlot();
    if (slot < 0 && (!demandFirst || isSpec)) return null;
    const job = {
      slot,
      id,
      offset,
      len,
      isSmall,
      isSpec,
      baseIndex,
      count,
      startedAt: 0,
      waiters: [],
      keys: [],
    };
    for (let j = 0; j < count; j++) {
      const k = isSmall ? -((baseIndex + j) * 4 + id + 1) : ((baseIndex + j) * 4 + id);
      job.keys.push(k);
      inflight.set(k, job);
    }
    if (demandFirst && !isSpec &&
        (specQueue.length || manifestPos < manifestQueue.length || activeSlots.some((other) => other?.isSpec))) {
      stats.ioDemandFirstHits = (stats.ioDemandFirstHits || 0) + 1;
    }
    if (slot < 0) demandQueue.push(job);
    else issue(job, slot);
    return job;
  }

  /** Hand a job to the workers. */
  function issue(job, slot) {
    const { id, offset, len } = job;
    const base = IO_SLOT_BASE + slot * IO_SLOT_STRIDE;
    const targetWorker = opfsCacheMiB > 0 && numWorkers > 1
      ? (Math.floor(offset / (1024 * 1024)) % numWorkers)
      : -1;
    ctrl[base + 1] = id;
    ctrl[base + 2] = offset >>> 0;
    ctrl[base + 3] = Math.floor(offset / 4294967296) >>> 0;
    ctrl[base + 4] = len >>> 0;
    ctrl[base + 5] = 0;
    ctrl[base + 6] = targetWorker;
    ctrl[base + 7] = 0;
    job.slot = slot;
    job.startedAt = performance.now();
    activeSlots[slot] = job;
    activeCount++;
    stats.poolDispatched = (stats.poolDispatched || 0) + 1;
    stats.poolMaxActive = Math.max(stats.poolMaxActive || 0, activeCount);
    Atomics.store(ctrl, base, IO_STATE_QUEUED);
    if (targetWorker >= 0 && targetWorker < 8) {
      Atomics.add(ctrl, IO_CTRL_WORKER_WORK + targetWorker, 1);
      Atomics.notify(ctrl, IO_CTRL_WORKER_WORK + targetWorker, 1);
    } else {
      Atomics.add(ctrl, IO_CTRL_WORK, 1);
      Atomics.notify(ctrl, IO_CTRL_WORK, 1);
    }
  }

  /** Start waiting read-ahead, without the chunks that the guest has asked for in the meantime. */
  function pumpSpec() {
    const missing = (id, ci) => !disks.cache.has(ci * 4 + id) && !inflight.has(ci * 4 + id);
    while (specQueue.length && !demandQueue.length && activeCount < specLimit) {
      const { id, ci, end } = specQueue.shift();
      let from = ci;
      while (from < end && !missing(id, from)) from++;
      let to = from;
      while (to < end && missing(id, to)) to++;
      if (from === to) {
        stats.ioSpecDropped = (stats.ioSpecDropped || 0) + 1;
        continue;
      }
      const off = from * BIG;
      dispatchSlot(id, off, Math.min((to - from) * BIG, disks.files[id].size - off), false, from, to - from, true);
    }
    for (const ahead of specQueue) {
      if (!ahead.deferred) stats.ioSpecDeferred = (stats.ioSpecDeferred || 0) + 1;
      ahead.deferred = true;
    }
  }

  function finishWaiter(w, status, quiet) {
    if (w.done) return;
    w.done = true;
    if (status === 0) {
      const overlay = disks.layers[w.id];
      const hasOverlay = overlay.size > 0;
      let p = w.offset;
      for (const dst of w.views) {
        let i = 0;
        while (i < dst.length) {
          if (hasOverlay) {
            const pg = Math.floor(p / PAGE);
            const ov = overlay.get(pg);
            if (ov) {
              const po = p % PAGE;
              const n = Math.min(PAGE - po, dst.length - i);
              dst.set(ov.subarray(po, po + n), i);
              i += n;
              p += n;
              continue;
            }
          }
          const chunkIdx = Math.floor(p / w.unit);
          const part = w.chunks.get(chunkIdx);
          const co = p % w.unit;
          // Look for a page written since the request at every page. Without demandFirst only the first one of each
          // chunk is looked up: the read then returns what the disk held before that write, which is as valid.
          const n = Math.min(w.unit - co, dst.length - i, demandFirst && hasOverlay ? PAGE - p % PAGE : w.unit);
          dst.set(part.subarray(co, co + n), i);
          i += n;
          p += n;
        }
      }
    }
    if (w.token.complete) w.token.complete(status, quiet);
    else w.token.earlyStatus = status;
  }

  function drain(quiet = false) {
    if (activeCount === 0) return 0;
    let completed = 0;
    for (let s = 0; s < IO_SLOTS; s++) {
      const job = activeSlots[s];
      if (!job) continue;
      const base = IO_SLOT_BASE + s * IO_SLOT_STRIDE;
      const st = Atomics.load(ctrl, base);
      if (st !== IO_STATE_DONE && st !== IO_STATE_ERROR) continue;

      const bytesRead = ctrl[base + 5] >>> 0;
      const opfsHits = ctrl[base + 7] >>> 0;
      const ok = st === IO_STATE_DONE && bytesRead === job.len;
      if (opfsHits) stats.opfsHits = (stats.opfsHits || 0) + opfsHits;
      if (opfsCacheMiB) stats.opfsWarm = opfsWarmCount();
      let fetched = null;
      if (ok) {
        const srcOff = IO_DATA_OFF + s * IO_SLOT_BYTES;
        const unit = job.isSmall ? SMALL : BIG;
        fetched = new Map();
        for (let j = 0; j < job.count; j++) {
          const partStart = srcOff + j * unit;
          const partEnd = Math.min(srcOff + bytesRead, partStart + unit);
          const copy = bounce.slice(partStart, partEnd);
          const idx = job.baseIndex + j;
          const cacheKey = idx * 4 + job.id;
          if (job.isSmall) {
            setSmall(cacheKey, copy);
            lastSmallKey = cacheKey;
            lastSmallBlock = copy;
          } else {
            setBig(cacheKey, copy);
            if (job.isManifestPrefetch) {
              prefetchedKeys.add(cacheKey);
              bootManifest?.notePrefetched(1);
              stats.manifestPrefetched = (stats.manifestPrefetched || 0) + 1;
            }
            if (j === 0 && !job.isSpec) {
              disks.lastKey = cacheKey;
              disks.lastBlock = copy;
            }
          }
          fetched.set(idx, copy);
        }
        disks.bytesRead += bytesRead;
        if (job.isSmall) stats.smallReads = (stats.smallReads || 0) + 1;
        else {
          stats.bigReads = (stats.bigReads || 0) + 1;
          const ahead = job.isSpec && !job.isManifestPrefetch ? job.count : job.count - 1;
          if (ahead) stats.prefetched = (stats.prefetched || 0) + ahead;
        }
      }

      // Release SAB slot and inflight keys BEFORE invoking completion callbacks.
      for (const k of job.keys) inflight.delete(k);
      activeSlots[s] = null;
      activeCount--;
      Atomics.store(ctrl, base, IO_STATE_FREE);
      const dt = performance.now() - job.startedAt;
      emaMs = emaMs ? emaMs * 0.85 + dt * 0.15 : dt;
      stats.poolMs = (stats.poolMs || 0) + dt;
      completed++;

      for (const { waiter, indices } of job.waiters) {
        if (waiter.done) continue;
        if (!ok) {
          finishWaiter(waiter, -5, quiet);
          continue;
        }
        for (const idx of indices) {
          const part = fetched.get(idx);
          if (part && !waiter.chunks.has(idx)) {
            waiter.chunks.set(idx, part);
            waiter.remaining--;
          }
        }
        if (waiter.remaining === 0) finishWaiter(waiter, 0, quiet);
      }
    }
    for (let s; demandQueue.length && (s = allocSlot()) >= 0;) issue(demandQueue.shift(), s);
    if (!closed) pumpSpec();
    if (!closed && manifestPos < manifestQueue.length) drainManifestPrefetch();
    return completed;
  }

  function drainManifestPrefetch() {
    if (closed || !workersStarted || manifestPos >= manifestQueue.length) return;
    // Always keep at least 24 of 32 slots free for live guest demand reads.
    let launched = 0;
    while (manifestPos < manifestQueue.length && activeCount < specLimit && launched < 4) {
      const [id, ci] = manifestQueue[manifestPos++];
      const file = disks.files[id];
      if (!file) continue;
      const off = ci * BIG;
      if (off >= file.size) continue;
      const cacheKey = ci * 4 + id;
      if (disks.cache.has(cacheKey) || inflight.has(cacheKey)) continue;
      // Coalesce up to 4 adjacent manifest chunks (512 KiB) into one FileReaderSync call.
      let count = 1;
      while (count < 4 && manifestPos < manifestQueue.length) {
        const [nid, nci] = manifestQueue[manifestPos];
        if (nid !== id || nci !== ci + count) break;
        const noff = nci * BIG;
        const nkey = nci * 4 + id;
        if (noff >= file.size || disks.cache.has(nkey) || inflight.has(nkey)) break;
        manifestPos++;
        count++;
      }
      const len = Math.min(count * BIG, file.size - off);
      const job = dispatchSlot(id, off, len, false, ci, count, true);
      if (!job) {
        manifestPos -= count;
        break;
      }
      job.isManifestPrefetch = true;
      launched++;
    }
  }

  function wrapDevice(device, id) {
    if (id !== 1 && id !== 2) throw Error('Expected file-backed disk');
    const file = disks.files[id];
    const syncRead = device.read;

    device.__ioPool = pool;
    device.read = (offset, views) => {
      if (closed) return syncRead(offset, views);
      let span = 0;
      for (const v of views) span += v.byteLength;
      if (span === 0) return;
      const end = offset + span;
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(end) || end > file.size) {
        throw Error('Invalid local disk range');
      }

      // Overlay pages take the fast synchronous path (overlay is already in RAM).
      const overlay = disks.layers[id];
      if (overlay.size) {
        for (let pg = Math.floor(offset / PAGE); pg * PAGE < end; pg++) {
          if (overlay.has(pg)) return syncRead(offset, views);
        }
      }

      // Fast synchronous hit check: if every 4 KiB page is cached, scatter directly.
      // Use floating-point division (never bitwise &) so >2 GiB disk offsets stay exact.
      let allCached = true;
      for (let p = Math.floor(offset / PAGE) * PAGE; p < end; p += PAGE) {
        const bi = Math.floor(p / BIG), bk = bi * 4 + id;
        if (disks.lastKey === bk || disks.cache.has(bk)) {
          if (prefetchedKeys.delete(bk)) {
            bootManifest?.noteHit(1);
            stats.manifestHits = (stats.manifestHits || 0) + 1;
          }
          continue;
        }
        if (adaptive) {
          const si = Math.floor(p / SMALL), sk = si * 4 + id;
          if (lastSmallKey === sk || smallCache.has(sk)) continue;
        }
        allCached = false;
        break;
      }
      if (allCached) {
        let p = offset;
        for (const dst of views) {
          let i = 0;
          while (i < dst.length) {
            const pgStart = Math.floor(p / PAGE) * PAGE;
            const pageBytes = lookupCachedPage(id, pgStart);
            const po = p - pgStart;
            const n = Math.min(PAGE - po, dst.length - i);
            dst.set(pageBytes.subarray(po, po + n), i);
            i += n;
            p += n;
          }
        }
        stats.cacheHits = (stats.cacheHits || 0) + 1;
        return;
      }

      // Decide 16 KiB small-random vs 128 KiB..1 MiB sequential chunk unit.
      const firstBig = Math.floor(offset / BIG);
      const lastBig = Math.floor((end - 1) / BIG);
      if (bootManifest?.isRecording()) {
        for (let ci = firstBig; ci <= lastBig; ci++) bootManifest.record(id, ci);
      }
      const firstSmall = Math.floor(offset / SMALL);
      const lastSmall = Math.floor((end - 1) / SMALL);
      const bigKey0 = firstBig * 4 + id;
      const smallKey0 = firstSmall * 4 + id;
      const useSmall = adaptive && span < 32768 && firstSmall === lastSmall &&
        !bigNext.has(bigKey0) && !smallNext.has(smallKey0);

      if (useSmall) {
        // Track 3B: when CPU 0 is idle on I/O (queue depth 0), worker wake
        // latency is high under vCPU saturation, and the OPFS cache is cold,
        // serve single-depth small faults synchronously (~0.9 ms).
        if (hybrid && activeCount === 0 && emaMs > hybridThresholdMs && opfsWarmCount() === 0) {
          stats.hybridSync = (stats.hybridSync || 0) + 1;
          return syncRead(offset, views);
        }
        const key = -(smallKey0 + 1);
        let job = inflight.get(key);
        if (!job) {
          const off = firstSmall * SMALL;
          const len = Math.min(SMALL, file.size - off);
          job = dispatchSlot(id, off, len, true, firstSmall, 1);
          if (!job) return syncRead(offset, views);
          track(smallNext, smallKey0 + 4, 1);
        } else {
          stats.poolJoined = (stats.poolJoined || 0) + 1;
        }
        const token = { __ioPending: true, complete: null, earlyStatus: null };
        const waiter = { id, offset, views, unit: SMALL, chunks: new Map(), remaining: 1, done: false, token };
        job.waiters.push({ waiter, indices: [firstSmall] });
        return token;
      }

      // Sequential / multi-chunk 128 KiB path.
      const needed = [];
      const chunks = new Map();
      for (let ci = firstBig; ci <= lastBig; ci++) {
        const k = ci * 4 + id;
        const cached = disks.lastKey === k ? disks.lastBlock : disks.cache.get(k);
        if (cached) chunks.set(ci, cached);
        else needed.push(ci);
      }

      // Ensure we have enough free slots before attaching waiters (atomic all-or-fallback).
      const pendingByJob = new Map();
      const toDispatch = [];
      let idxPos = 0;
      while (idxPos < needed.length) {
        const ci = needed[idxPos];
        const existing = inflight.get(ci * 4 + id);
        if (existing) {
          stats.poolJoined = (stats.poolJoined || 0) + 1;
          let arr = pendingByJob.get(existing);
          if (!arr) { arr = []; pendingByJob.set(existing, arr); }
          arr.push(ci);
          idxPos++;
          continue;
        }
        // Build one contiguous batch up to 8 chunks (1 MiB), including sequential read-ahead.
        const key = ci * 4 + id;
        if (smallNext.has(smallKey0)) smallNext.delete(smallKey0);
        const predicted = bigNext.get(key) || 1;
        const maxFromFile = Math.ceil(file.size / BIG) - ci;
        const maxInSuperblock = opfsCacheMiB > 0 && numWorkers > 1 ? 8 - (ci & 7) : 8;
        let runNeeded = 1;
        while (idxPos + runNeeded < needed.length && needed[idxPos + runNeeded] === ci + runNeeded &&
               runNeeded < 8 && !inflight.has((ci + runNeeded) * 4 + id)) {
          runNeeded++;
        }
        let count = runNeeded;
        const want = Math.min(Math.max(predicted, runNeeded), Math.max(runNeeded, maxInSuperblock), 8, maxFromFile);
        while (count < want && !disks.cache.has((ci + count) * 4 + id) && !inflight.has((ci + count) * 4 + id)) {
          count++;
        }
        toDispatch.push({ ci, count, predicted, runNeeded, reqIndices: needed.slice(idxPos, idxPos + runNeeded) });
        idxPos += runNeeded;
      }

      if (!demandFirst && toDispatch.length > IO_SLOTS - activeCount) {
        return syncRead(offset, views);
      }

      const token = { __ioPending: true, complete: null, earlyStatus: null };
      const waiter = { id, offset, views, unit: BIG, chunks, remaining: needed.length, done: false, token };

      for (const [job, indices] of pendingByJob) {
        job.waiters.push({ waiter, indices });
      }
      for (const req of toDispatch) {
        const key = req.ci * 4 + id;
        bigNext.delete(key);
        const next = Math.min(8, Math.max(2, req.predicted * 2));
        track(bigNext, key + 4 * req.count, next);
        const count = demandFirst ? req.runNeeded : req.count;
        const off = req.ci * BIG;
        const len = Math.min(count * BIG, file.size - off);
        const job = dispatchSlot(id, off, len, false, req.ci, count);
        if (!job) return syncRead(offset, views);
        job.waiters.push({ waiter, indices: req.reqIndices });
        if (count < req.count) {
          track(bigNext, key + 4 * count, next); // the stream may get there before its read-ahead does
          specQueue.push({ id, ci: req.ci + count, end: req.ci + req.count, deferred: false });
        }
      }
      while (specQueue.length > SPEC_QUEUE_MAX) {
        specQueue.shift();
        stats.ioSpecDropped = (stats.ioSpecDropped || 0) + 1;
      }
      pumpSpec();
      return token;
    };

    const origClose = device.close;
    device.close = () => {
      origClose?.();
    };
  }

  function attachKernel(kernel) {
    const irqBuf = kernel.sharedMemory && kernel.memory ? kernel.memory.buffer : null;
    const irqAddr = typeof kernel.irqAddr === 'number' ? kernel.irqAddr : -1;
    startWorkers(irqBuf, irqAddr);
    if (manifestPos < manifestQueue.length) drainManifestPrefetch();
    if (kernel.block) kernel.block._drainIo = () => drain(true);
    const prev = kernel.poller;
    kernel.poller = {
      poll() {
        prev?.poll();
        drain(false);
      },
      idle() {
        // Dekker handshake: publish IDLE=1, then drain once before sleeping.
        Atomics.store(ctrl, IO_CTRL_IDLE, 1);
        const hadPrev = prev ? prev.idle() : false;
        const hadIo = drain(false) > 0;
        if (hadPrev || hadIo) {
          Atomics.store(ctrl, IO_CTRL_IDLE, 0);
          return true;
        }
        return false;
      },
      awake() {
        Atomics.store(ctrl, IO_CTRL_IDLE, 0);
        drain(false);
        prev?.awake();
      },
    };
  }

  function close() {
    if (closed) return;
    closed = true;
    Atomics.store(ctrl, IO_CTRL_SHUTDOWN, 1);
    Atomics.add(ctrl, IO_CTRL_WORK, 1);
    Atomics.notify(ctrl, IO_CTRL_WORK, numWorkers);
    for (let i = 0; i < Math.min(numWorkers, 8); i++) {
      Atomics.add(ctrl, IO_CTRL_WORKER_WORK + i, 1);
      Atomics.notify(ctrl, IO_CTRL_WORKER_WORK + i, 1);
    }
    for (const w of workers) w.terminate();
    workers.length = 0;
  }

  const pool = { sab, ctrl, bounce, wrapDevice, attachKernel, drain, drainManifestPrefetch, close };
  return pool;
}

export function attachIoPoolPoller(kernel) {
  const seen = new Set();
  for (const d of kernel.block?.disks || []) {
    const pool = d?.__ioPool;
    if (pool && !seen.has(pool)) {
      seen.add(pool);
      pool.attachKernel(kernel);
    }
  }
}
