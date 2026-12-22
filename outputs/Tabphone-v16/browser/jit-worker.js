// lz4.mjs
var HASH_LOG = 14;
var HASH_SIZE = 1 << HASH_LOG;
var HASH_SHIFT = 32 - HASH_LOG;
var MIN_MATCH = 4;
var MF_LIMIT = 12;
var LAST_LITERALS = 5;
var MAX_DISTANCE = 65535;
var wasmInst = null;
var wasmMemU8 = null;
var wasmMemU32 = null;
function refreshWasmViews() {
  if (!wasmInst) return;
  const buf = wasmInst.exports.memory.buffer;
  if (!wasmMemU8 || wasmMemU8.buffer !== buf) {
    wasmMemU8 = new Uint8Array(buf);
    wasmMemU32 = new Uint32Array(buf);
  }
}
function initLz4Wasm(source) {
  if (!source) return false;
  try {
    const mod = source instanceof WebAssembly.Module ? source : new WebAssembly.Module(source instanceof Uint8Array ? source : new Uint8Array(source));
    const inst = new WebAssembly.Instance(mod, {});
    if (typeof inst.exports.reserve !== "function" || typeof inst.exports.lz4_compress !== "function" || typeof inst.exports.lz4_decompress !== "function" || typeof inst.exports.hash_chunk_64 !== "function") return false;
    wasmInst = inst;
    wasmMemU8 = null;
    wasmMemU32 = null;
    refreshWasmViews();
    return true;
  } catch {
    wasmInst = null;
    return false;
  }
}
function lz4CompressBound(len) {
  return len + Math.floor(len / 255) + 16;
}
function lz4Compress(src, hashTable = null, outBuf = null, maxOut = 0) {
  const srcLen = src.byteLength;
  if (srcLen === 0) return new Uint8Array(0);
  const limit = maxOut > 0 ? maxOut : lz4CompressBound(srcLen);
  if (wasmInst && srcLen <= 16 * 1024 * 1024) {
    const dstCap = limit + 32;
    const srcAligned = srcLen + 15 & ~15;
    const ptr = wasmInst.exports.reserve(srcAligned + dstCap) >>> 0;
    if (ptr !== 0) {
      refreshWasmViews();
      wasmMemU8.set(src, ptr);
      const dstPtr = ptr + srcAligned;
      const n = wasmInst.exports.lz4_compress(ptr, srcLen, dstPtr, dstCap, maxOut > 0 ? maxOut : 0);
      if (n < 0) return null;
      if (outBuf && outBuf.byteLength >= n) {
        outBuf.set(wasmMemU8.subarray(dstPtr, dstPtr + n), 0);
        return outBuf.subarray(0, n);
      }
      return wasmMemU8.slice(dstPtr, dstPtr + n);
    }
  }
  const dst = outBuf && outBuf.byteLength >= limit + 32 ? outBuf : new Uint8Array(limit + 32);
  const table = hashTable && hashTable.length === HASH_SIZE ? hashTable : new Int32Array(HASH_SIZE);
  table.fill(-1);
  let s = 0;
  let anchor = 0;
  let d = 0;
  const mflimit = srcLen - MF_LIMIT;
  const matchLimit = srcLen - LAST_LITERALS;
  if (srcLen >= MF_LIMIT + 1) {
    while (s <= mflimit) {
      let matchPos = -1;
      let step = 1;
      let searchMatchNb = 1 << 6;
      while (s <= mflimit) {
        const v = src[s] | src[s + 1] << 8 | src[s + 2] << 16 | src[s + 3] << 24;
        const h = Math.imul(v, 2654435761) >>> HASH_SHIFT;
        const ref = table[h];
        table[h] = s;
        if (ref >= 0 && s - ref <= MAX_DISTANCE && src[ref] === src[s] && src[ref + 1] === src[s + 1] && src[ref + 2] === src[s + 2] && src[ref + 3] === src[s + 3]) {
          matchPos = ref;
          break;
        }
        s += step;
        step = searchMatchNb++ >>> 6;
      }
      if (matchPos < 0) break;
      while (s > anchor && matchPos > 0 && src[s - 1] === src[matchPos - 1]) {
        s--;
        matchPos--;
      }
      const litLen = s - anchor;
      const dist = s - matchPos;
      let m = s + MIN_MATCH;
      let r = matchPos + MIN_MATCH;
      while (m < matchLimit && src[m] === src[r]) {
        m++;
        r++;
      }
      const matchLen = m - s - MIN_MATCH;
      const needed = 1 + (litLen >= 15 ? Math.floor((litLen - 15) / 255) + 1 : 0) + litLen + 2 + (matchLen >= 15 ? Math.floor((matchLen - 15) / 255) + 1 : 0);
      if (d + needed > limit) return null;
      const litTok = litLen < 15 ? litLen : 15;
      const matchTok = matchLen < 15 ? matchLen : 15;
      dst[d++] = litTok << 4 | matchTok;
      if (litLen >= 15) {
        let rem = litLen - 15;
        while (rem >= 255) {
          dst[d++] = 255;
          rem -= 255;
        }
        dst[d++] = rem;
      }
      if (litLen > 0) {
        dst.set(src.subarray(anchor, s), d);
        d += litLen;
      }
      dst[d++] = dist & 255;
      dst[d++] = dist >>> 8 & 255;
      if (matchLen >= 15) {
        let rem = matchLen - 15;
        while (rem >= 255) {
          dst[d++] = 255;
          rem -= 255;
        }
        dst[d++] = rem;
      }
      s = m;
      anchor = s;
      if (s <= mflimit) {
        const p = s - 2;
        const v2 = src[p] | src[p + 1] << 8 | src[p + 2] << 16 | src[p + 3] << 24;
        table[Math.imul(v2, 2654435761) >>> HASH_SHIFT] = p;
      }
    }
  }
  const lastLit = srcLen - anchor;
  const lastNeeded = 1 + (lastLit >= 15 ? Math.floor((lastLit - 15) / 255) + 1 : 0) + lastLit;
  if (d + lastNeeded > limit) return null;
  if (lastLit >= 15) {
    dst[d++] = 240;
    let rem = lastLit - 15;
    while (rem >= 255) {
      dst[d++] = 255;
      rem -= 255;
    }
    dst[d++] = rem;
  } else {
    dst[d++] = lastLit << 4;
  }
  if (lastLit > 0) {
    dst.set(src.subarray(anchor, srcLen), d);
    d += lastLit;
  }
  return outBuf ? dst.subarray(0, d) : dst.slice(0, d);
}
function lz4Decompress(src, rawLen, outBuf = null) {
  const dst = outBuf ?? new Uint8Array(rawLen);
  if (dst.byteLength < rawLen) throw Error("LZ4 destination too small");
  if (rawLen === 0) {
    if (src.byteLength !== 0) throw Error("LZ4 trailing bytes");
    return dst.subarray(0, 0);
  }
  if (wasmInst && rawLen <= 16 * 1024 * 1024 && src.byteLength <= 17 * 1024 * 1024) {
    const srcAligned = src.byteLength + 15 & ~15;
    const ptr = wasmInst.exports.reserve(srcAligned + rawLen) >>> 0;
    if (ptr !== 0) {
      refreshWasmViews();
      wasmMemU8.set(src, ptr);
      const dstPtr = ptr + srcAligned;
      const n = wasmInst.exports.lz4_decompress(ptr, src.byteLength, dstPtr, rawLen);
      if (n < 0) throw Error("LZ4 decode error " + n);
      dst.set(wasmMemU8.subarray(dstPtr, dstPtr + rawLen), 0);
      return dst.subarray(0, rawLen);
    }
  }
  const srcLen = src.byteLength;
  let s = 0;
  let d = 0;
  while (s < srcLen) {
    const token = src[s++];
    let litLen = token >>> 4;
    if (litLen === 15) {
      let b;
      do {
        if (s >= srcLen) throw Error("LZ4 truncated literal length");
        b = src[s++];
        litLen += b;
      } while (b === 255);
    }
    if (s + litLen > srcLen || d + litLen > rawLen) {
      throw Error("LZ4 literal bounds exceeded");
    }
    if (litLen > 0) {
      dst.set(src.subarray(s, s + litLen), d);
      s += litLen;
      d += litLen;
    }
    if (s >= srcLen) break;
    if (s + 2 > srcLen) throw Error("LZ4 truncated match offset");
    const dist = src[s] | src[s + 1] << 8;
    s += 2;
    if (dist === 0 || dist > d) throw Error("LZ4 invalid match offset");
    let matchLen = (token & 15) + MIN_MATCH;
    if ((token & 15) === 15) {
      let b;
      do {
        if (s >= srcLen) throw Error("LZ4 truncated match length");
        b = src[s++];
        matchLen += b;
      } while (b === 255);
    }
    if (d + matchLen > rawLen) throw Error("LZ4 match bounds exceeded");
    let ref = d - dist;
    if (dist >= matchLen) {
      dst.copyWithin(d, ref, ref + matchLen);
      d += matchLen;
    } else {
      for (let i = 0; i < matchLen; i++) {
        dst[d++] = dst[ref++];
      }
    }
  }
  if (d !== rawLen) throw Error("LZ4 decoded length mismatch");
  return dst.subarray(0, rawLen);
}

// jit-worker.mjs
var DIR_NAME = "tabphone-v10-jit-cache";
var FORMAT_VERSION = 2;
var RECORD_MAGIC = 1414548018;
var FLAG_LZ4 = 1;
var FLAG_UI = 2;
var RECORD_HDR = 24;
var MAX_OPFS_BYTES = 32 * 1024 * 1024;
var MAX_OPFS_ENTRIES = 16384;
var MAX_MEM_CACHE = 8192;
var PREWARM_BATCH = 16;
var FALLBACK_SETTLE_MS = 18e4;
var MAX_CONCURRENT_HI = 8;
var MAX_CONCURRENT_LO_BOOT = 8;
var MAX_CONCURRENT_LO_POST = 4;
var ENABLE_CLUSTER_BROADCAST = true;
var MAX_CLUSTER_QUEUE = 128;
var UI_CLUSTERS = [
  [2, 3, 4],
  // backboardd / compositor
  [5, 6, 7],
  // SpringBoard
  [8, 9, 10, 11]
  // foreground .app
];
function clusterSiblings(cpuId) {
  if (cpuId >= 2 && cpuId <= 4) return UI_CLUSTERS[0];
  if (cpuId >= 5 && cpuId <= 7) return UI_CLUSTERS[1];
  if (cpuId >= 8 && cpuId <= 11) return UI_CLUSTERS[2];
  return null;
}
var enc = new TextEncoder();
var lz4Hash = new Int32Array(1 << 14);
var lz4Scratch = new Uint8Array(65536 + 512);
var lz4Ready = false;
var lz4LoadPromise = null;
async function ensureLz4() {
  if (lz4Ready) return true;
  if (!lz4LoadPromise) {
    lz4LoadPromise = (async () => {
      if (typeof fetch !== "function" || typeof WebAssembly?.compile !== "function") return false;
      try {
        const res = await fetch(new URL("./lz4", import.meta.url));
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
var compiled = /* @__PURE__ */ new Map();
var persistedKeys = /* @__PURE__ */ new Set();
var ports = /* @__PURE__ */ new Map();
var prewarmedItems = [];
var clusterPending = /* @__PURE__ */ new Map();
var clusterFlushTimer = null;
var hiQueue = [];
var loQueue = [];
var activeHi = 0;
var activeLo = 0;
var shardId = 0;
var shardCount = 1;
var opfsHandle = null;
var opfsWritePos = 0;
var opfsMaxBytes = MAX_OPFS_BYTES;
var opfsMaxEntries = MAX_OPFS_ENTRIES;
var opfsEnabled = false;
var bootSettled = false;
var jitReady = null;
var lastWake = new Float64Array(32);
var writeQueue = [];
var writeTimer = null;
var settleTimer = null;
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
    writeTimer = setTimeout(drainPersist, 1e3);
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
      dv.setUint32(4, Number(item.key >> 32n & 0xffffffffn), true);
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
    try {
      opfsHandle.flush();
    } catch {
    }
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
      target.postMessage({ t: "prewarm-batch", items: batch });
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
  entry.bmask = (entry.bmask || 0) | 1 << cpuId;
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
    entry.bmask = (entry.bmask || 0) | 1 << cpuId;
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
        port.postMessage({ t: "compiled", slot, gen, key, bytes, module, other: !!other, hot: !!hot, cached });
      } catch {
      }
      if (jitReady && bootSettled && isHi) {
        const now = performance.now();
        if (now - lastWake[cpuId] >= 2) {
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
        port.postMessage({ t: "compile-error", slot, gen, key });
      } catch {
      }
      pumpQueues();
    }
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
    } catch {
    }
    const logFile = await dir.getFileHandle(logName, { create: true });
    if (typeof logFile.createSyncAccessHandle !== "function") return;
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
          const key = hi << 32n | lo;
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
    try {
      opfsHandle?.close();
    } catch {
    }
    opfsHandle = null;
    opfsEnabled = false;
    return;
  }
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
          p.postMessage({ t: "prewarm-batch", items: msgItems });
          const bit = 1 << cid;
          for (const r of ok) r.entry.bmask |= bit;
        } catch {
        }
      }
    }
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
      try {
        port.postMessage({ t: "prewarm-batch", items: batch });
      } catch {
        return;
      }
    }
    if (idx < prewarmedItems.length) setTimeout(step, 0);
  };
  setTimeout(step, 0);
}
function handlePortMessage(cpuId, port, data) {
  if (!data) return;
  if (data.t === "record") {
    enqueuePersist(data.key, data.bytes, !!data.ui || cpuId >= 2 && cpuId <= 11);
    return;
  }
  if (data.t !== "compile") return;
  const { slot, gen, key, bytes, hot, other } = data;
  const isHi = cpuId >= 2 && cpuId <= 11;
  const existing = compiled.get(key);
  if (existing && bytesEqual(existing.bytes, bytes)) {
    existing.bmask = (existing.bmask || 0) | 1 << cpuId;
    enqueuePersist(key, existing.bytes, isHi);
    existing.promise.then(
      (module) => {
        try {
          port.postMessage({ t: "compiled", slot, gen, key, bytes, module, other: !!other, hot: !!hot, cached: true });
        } catch {
        }
        if (jitReady && bootSettled && isHi) {
          const now = performance.now();
          if (now - lastWake[cpuId] >= 2) {
            lastWake[cpuId] = now;
            Atomics.store(jitReady, cpuId, 1);
          }
        }
        if (isHi) broadcastToCluster(cpuId, key, existing, module);
      },
      () => {
        try {
          port.postMessage({ t: "compile-error", slot, gen, key });
        } catch {
        }
      }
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
  if (data.t === "init") {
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
  if (data.t === "boot-settled") {
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    if (!bootSettled) {
      bootSettled = true;
      if (writeQueue.length && !writeTimer) writeTimer = setTimeout(drainPersist, 250);
    }
    return;
  }
  if (data.t === "attach-ready" && data.buffer instanceof SharedArrayBuffer && Number.isFinite(data.byteOffset)) {
    jitReady = new Int32Array(data.buffer, data.byteOffset, 32);
    return;
  }
  if (data.t === "attach" && data.port) {
    const cpuId = data.cpu;
    ports.get(cpuId)?.close();
    ports.set(cpuId, data.port);
    data.port.onmessage = (ev) => handlePortMessage(cpuId, data.port, ev.data);
    if (prewarmedItems.length) dripPrewarmToCpu(cpuId, data.port);
    return;
  }
  if (data.t === "close") {
    if (writeTimer) {
      clearTimeout(writeTimer);
      writeTimer = null;
    }
    if (clusterFlushTimer) {
      clearTimeout(clusterFlushTimer);
      clusterFlushTimer = null;
    }
    clusterPending.clear();
    drainPersist();
    try {
      opfsHandle?.flush();
    } catch {
    }
    try {
      opfsHandle?.close();
    } catch {
    }
    opfsHandle = null;
    for (const p of ports.values()) p.close();
    ports.clear();
  }
};
