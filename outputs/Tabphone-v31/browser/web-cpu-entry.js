// jit-emitter.mjs
var REGION = 4;
var isRegion = (bytes) => bytes[0] === 75;
var stampOf = (region) => new DataView(region.buffer, region.byteOffset).getUint32(4, true);

// wasm-coloring.mjs
var MAX_DUMMIES = 64;
var WASM_HEAD = [0, 97, 115, 109, 1, 0, 0, 0];
var EMPTY_TYPE = [96, 0, 0];
var DUMMY_BODIES = new Uint8Array(3 * MAX_DUMMIES).map((_, i) => [2, 0, 11][i % 3]);
function dummiesFor(key, mod) {
  let x = BigInt.asUintN(64, key) >> 4n;
  x = BigInt.asUintN(64, (x ^ x >> 30n) * 0xbf58476d1ce4e5b9n);
  x = BigInt.asUintN(64, (x ^ x >> 27n) * 0x94d049bb133111ebn);
  return 1 + Number((x ^ x >> 31n) % BigInt(mod));
}
var src = null;
var at = 0;
function refuse() {
  throw Error("Not a module this can color");
}
function uleb() {
  let value = 0;
  for (let scale = 1; scale < 2 ** 35; scale *= 128) {
    const b = src[at++] ?? refuse();
    value += (b & 127) * scale;
    if (b < 128) return value;
  }
  return refuse();
}
function leb(value) {
  const out = [];
  do {
    out.push(value % 128 + 128);
    value = Math.floor(value / 128);
  } while (value);
  out[out.length - 1] -= 128;
  return out;
}
function emptyType(n) {
  let empty = n;
  for (let i = 0; i < n; i++) {
    if (src[at++] !== 96) refuse();
    let values = 0;
    for (let side = 0; side < 2; side++) {
      for (let k = uleb(); k > 0; k--, values++) {
        const type = src[at++];
        if (!(type >= 123 && type <= 127) && type !== 112 && type !== 111) refuse();
      }
    }
    if (!values && empty === n) empty = i;
  }
  return empty;
}
function transform(count) {
  if (WASM_HEAD.some((b, i) => src[i] !== b)) refuse();
  const parts = [WASM_HEAD];
  let type = -1;
  let longer = 0;
  for (at = WASM_HEAD.length; at < src.length; ) {
    const start = at;
    const id = src[at++];
    const stop = uleb() + at;
    if (stop > src.length) refuse();
    if (id === 1 || id === 3 || id === 10) {
      const n = uleb();
      const list = at;
      let more = count;
      let tail = DUMMY_BODIES.subarray(0, 3 * count);
      if (id === 1) {
        type = emptyType(n);
        if (at !== stop || type > 127) refuse();
        more = type === n ? 1 : 0;
        tail = more ? EMPTY_TYPE : [];
      } else if (id === 3) {
        tail = new Uint8Array(count).fill(type);
      }
      if (type < 0 || list > stop) refuse();
      const total2 = leb(n + more);
      parts.push([id], leb(total2.length + stop - list + tail.length), total2, src.subarray(list, stop), tail);
      longer++;
    } else {
      parts.push(src.subarray(start, stop));
    }
    at = stop;
  }
  if (longer !== 3) refuse();
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let to = 0;
  for (const part of parts) {
    out.set(part, to);
    to += part.length;
  }
  return out;
}
function colorWasmModule(bytes, dummyCount) {
  if (!Number.isInteger(dummyCount) || dummyCount < 1 || dummyCount > MAX_DUMMIES) return bytes;
  src = bytes;
  try {
    return transform(dummyCount);
  } catch {
    return bytes;
  } finally {
    src = null;
  }
}

// modules.mjs
var stride = 20;
var base = 16 * stride * 4;
var slots = 1 << 18;
var shared;
var counts;
var table;
var cpu;
var limit;
var total = 0;
var asyncPorts = [];
var asyncInstaller = null;
var asyncInFlight = 0;
var animActive = false;
var cache = /* @__PURE__ */ new Map();
var peers = /* @__PURE__ */ new Map();
var recorded = /* @__PURE__ */ new Map();
var prewarmOrder = [];
var jitCounters = [
  "livePacksBuilt",
  "livePackRegions",
  "livePackSwaps",
  "livePackSkippedStale",
  "livePackRepacks",
  "turbofanPretiered",
  "turbofanPretierMs",
  "dedupHits",
  "packProbeSoloNs",
  "packProbePackedNs",
  "opfsLoadedUnique",
  "opfsUniqueHits",
  "opfsBytesWritten",
  "tfBeforeInstall",
  "tfHeld",
  "tfHeldCapped",
  "tfHeldMs",
  "coloredModules",
  "coloredDummiesTotal",
  "colorSkipped",
  "tfUiWaited",
  "tfUiPromoted",
  "tfUiCapped",
  "tfUiWaitMs",
  "bgBootDeferred",
  "opfsMigrated",
  "tfActivePromoted",
  "tfActiveMs",
  "tfActivePreempted",
  "fgPrioServed",
  "bgDeferred",
  "opfsWritesDeferred",
  "opfsFlushCount"
];
var liveHeader = 256;
var liveSlots = 8192;
var liveCpus = 12;
var slotView = null;
var liveCounters = null;
var lastEntry = null;
var asyncSwapper = null;
var asyncFailer = null;
var slotKeys = /* @__PURE__ */ new Map();
function foregroundCpu(id) {
  return id === 0 || id >= 2 && id <= 11;
}
function shardForKey(key, numShards) {
  if (numShards <= 1) return 0;
  return Number(key >> 4n & BigInt(numShards - 1));
}
function isAnimActive() {
  return animActive;
}
function isTouchActive() {
  return !!(shared?.touchActive && Atomics.load(shared.touchActive, 0));
}
var firstBgCpu = 12;
function colorModule(bytes, key, mod, counters) {
  if (!mod) return bytes;
  const count = (name, n2) => Atomics.add(counters, jitCounters.indexOf(name), n2);
  const n = dummiesFor(key, mod), out = colorWasmModule(bytes, n);
  if (out === bytes) count("colorSkipped", 1);
  else {
    count("coloredModules", 1);
    count("coloredDummiesTotal", n);
  }
  return out;
}
function colorHere(bytes, key) {
  return colorModule(bytes, key, shared.colorUiOnly && cpu >= firstBgCpu ? 0 : shared.colorMod, liveCounters);
}
function remember(key, entry) {
  if (!limit || entry.bytes.length > limit) return;
  const maxEntries = limit >= 16 << 20 ? 24576 : limit >= 8 << 20 ? 8192 : limit >= 1 << 20 ? 4096 : 256;
  if (cache.has(key)) {
    total -= cache.get(key).bytes.length;
    cache.delete(key);
  }
  while (total + entry.bytes.length > limit || cache.size >= maxEntries) {
    const first = cache.keys().next().value;
    total -= cache.get(first).bytes.length;
    cache.delete(first);
  }
  cache.set(key, entry);
  total += entry.bytes.length;
}
function offer(peer, entry) {
  if (peer.outstanding >= (limit >= 1 << 20 ? 64 : 12)) return false;
  try {
    peer.port.postMessage(entry);
    peer.outstanding++;
    counts[7]++;
    return true;
  } catch {
    counts[10]++;
    return false;
  }
}
function dripPrewarm(peer) {
  while (peer.prewarmIdx < prewarmOrder.length) {
    const entry = cache.get(prewarmOrder[peer.prewarmIdx]);
    if (!entry) {
      peer.prewarmIdx++;
      continue;
    }
    if (!offer(peer, entry)) break;
    peer.prewarmIdx++;
  }
}
function listen(id, port) {
  const peer = { port, outstanding: 0, prewarmIdx: 0 };
  peers.set(id, peer);
  port.onmessage = ({ data }) => {
    if (data === null) {
      peer.outstanding = Math.max(0, peer.outstanding - 1);
      if (cpu === 0 && peer.prewarmIdx < prewarmOrder.length) dripPrewarm(peer);
      return;
    }
    port.postMessage(null);
    const { key, bytes, module } = data;
    if (!(module instanceof WebAssembly.Module) || !(bytes instanceof Uint8Array) || bytes.length > limit) return;
    const existing = cache.get(key);
    if (existing) return;
    const entry = { key, bytes, module, remote: true };
    remember(key, entry);
    counts[8]++;
    if (cpu === 0 && !isTouchActive() && !isAnimActive()) {
      for (const [other, p] of peers) if (other !== id) offer(p, entry);
    }
  };
  port.onmessageerror = () => {
    counts[10]++;
  };
  if (cpu === 0 && prewarmOrder.length) dripPrewarm(peer);
}
function listenAsync(port, shard = 0) {
  asyncPorts[shard] = port;
  port.onmessage = ({ data }) => {
    if (!data) return;
    if (data.t === "prewarm-batch" && Array.isArray(data.items)) {
      for (const item of data.items) {
        const { key, bytes, module, exportName = "f", id } = item;
        if (!(module instanceof WebAssembly.Module) || !(bytes instanceof Uint8Array) || bytes.length > limit) continue;
        if (cache.has(key)) continue;
        const entry = { key, bytes, module, exportName, remote: true, id, opfs: !data.cluster };
        remember(key, entry);
        if (cpu === 0 && !shared?.asyncJit) prewarmOrder.push(key);
        counts[data.cluster ? 19 : 15]++;
      }
      if (cpu === 0 && !shared?.asyncJit) for (const p of peers.values()) dripPrewarm(p);
      return;
    }
    if (data.t === "compile-error") {
      asyncInFlight = Math.max(0, asyncInFlight - 1);
      asyncFailer?.(data.slot, data.gen);
      return;
    }
    if (data.t === "liveSuperSwap") {
      const { module, items, regions } = data;
      if (!(module instanceof WebAssembly.Module)) return;
      const swapped = asyncSwapper ? asyncSwapper(items, module) : 0;
      for (const { key, id, exportName } of regions) {
        const old = cache.get(key);
        if (old && old.id === id) {
          old.module = module;
          old.exportName = exportName;
        }
      }
      Atomics.add(liveCounters, jitCounters.indexOf("livePackSwaps"), swapped);
      Atomics.add(liveCounters, jitCounters.indexOf("livePackSkippedStale"), items.length - swapped);
      return;
    }
    if (data.t === "compiled-super") {
      const { module, items } = data;
      if (!Array.isArray(items)) return;
      asyncInFlight = Math.max(0, asyncInFlight - items.length);
      if (!(module instanceof WebAssembly.Module)) {
        for (const { slot, gen } of items) asyncFailer?.(slot, gen);
        return;
      }
      counts[16]++;
      counts[17] += items.length;
      for (const item of items) {
        const { slot, gen, key, bytes, exportName = "f", other, cached, id } = item;
        if (cached) {
          counts[4]++;
          counts[9]++;
        }
        if (limit && bytes instanceof Uint8Array && bytes.length <= limit) {
          const entry = { key, bytes, module, exportName, remote: !!cached, id };
          remember(key, entry);
          if (other && !shared?.asyncJit) for (const p of peers.values()) offer(p, entry);
        }
        if (asyncInstaller && asyncInstaller(slot, gen, module, exportName)) {
          counts[14]++;
          noteSlot(slot, gen, item);
        }
      }
      return;
    }
    if (data.t === "compiled") {
      asyncInFlight = Math.max(0, asyncInFlight - 1);
      const { slot, gen, key, bytes, module, exportName = "f", other, hot, cached, id, opfs } = data;
      if (!(module instanceof WebAssembly.Module)) {
        asyncFailer?.(slot, gen);
        return;
      }
      if (cached) {
        counts[4]++;
        counts[9]++;
      }
      if (opfs) counts[18]++;
      if (limit && bytes instanceof Uint8Array && bytes.length <= limit) {
        const entry = { key, bytes, module, exportName, remote: !!cached, id, opfs };
        remember(key, entry);
        if (other && !shared?.asyncJit) for (const p of peers.values()) offer(p, entry);
      }
      if (asyncInstaller && asyncInstaller(slot, gen, module, exportName)) {
        counts[14]++;
        noteSlot(slot, gen, data);
      }
    }
  };
  port.onmessageerror = () => {
    asyncInFlight = 0;
    counts[10]++;
    asyncFailer?.();
  };
}
function attachAsyncInstaller(fn, swap = null, fail = null) {
  asyncInstaller = fn;
  asyncSwapper = swap;
  asyncFailer = fail;
  slotView?.fill(0);
  slotKeys.clear();
}
function noteSlot(slot, gen, entry = lastEntry) {
  if (!slotView) return;
  if (gen) slotKeys.set(slot, entry.key);
  else slotKeys.delete(slot);
  const i = (slot & liveSlots - 1) * 3;
  slotView[i + 1] = slot;
  slotView[i + 2] = gen && entry.id || 0;
  Atomics.store(slotView, i, gen);
}
function slotKey(slot) {
  return slotKeys.get(slot);
}
function monitor(state, id, port, aPort) {
  shared = state;
  if (!state) return;
  cpu = id;
  limit = state.limit;
  counts = new Uint32Array(state.buffer, stride * 4 * id, stride);
  table = new BigUint64Array(state.buffer, base);
  liveCounters = state.jitLive ? new Int32Array(state.jitLive, 0, jitCounters.length) : null;
  slotKeys.clear();
  slotView = state.jitLive?.byteLength > liveHeader && id >= 2 && id < liveCpus ? new Int32Array(state.jitLive, liveHeader + id * liveSlots * 12, liveSlots * 3) : null;
  if (port) listen(0, port);
  asyncPorts = [];
  const list = Array.isArray(aPort) ? aPort : aPort ? [aPort] : [];
  for (let i = 0; i < list.length; i++) if (list[i]) listenAsync(list[i], i);
}
function equal(a, b) {
  if (a.length !== b.length) return false;
  let i = 0;
  if (shared.words) {
    const av = new DataView(a.buffer, a.byteOffset, a.byteLength), bv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (; i + 4 <= a.length; i += 4) if (av.getUint32(i, true) !== bv.getUint32(i, true)) return false;
  }
  for (; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function fingerprint(bytes) {
  let a = 2166136261, b = bytes.length, i = 0;
  if (shared.words) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (; i + 4 <= bytes.length; i += 4) {
      const x = v.getUint32(i, true);
      a = Math.imul(a ^ x, 16777619);
      b = Math.imul(b ^ x, 2654435761);
    }
    a ^= a >>> 16;
    b ^= b >>> 16;
  }
  for (; i < bytes.length; i++) {
    a = Math.imul(a ^ bytes[i], 16777619);
    b = Math.imul(b ^ bytes[i], 2654435761);
  }
  return { a, key: BigInt(a >>> 0) << 32n | BigInt(b >>> 4) << 4n };
}
function maybeRecord({ key, bytes, id }) {
  if (!shared?.opfsJit || !asyncPorts.length || bytes.length < 64 || bytes.length > 65536) return;
  const n = (recorded.get(key) ?? 0) + 1;
  if (n === 1 ? recorded.size >= 10240 : !shared.opfsProfile) return;
  recorded.set(key, n);
  if (n & n - 1) return;
  try {
    asyncPorts[shardForKey(key, asyncPorts.length)]?.postMessage({ t: "record", key, uses: Math.ceil(n / 2), ...id ? { id } : { bytes } });
  } catch {
  }
}
function compileOrDefer(bytes, owned, slot, gen, flags = 0) {
  const region = !!(flags & REGION) || isRegion(bytes);
  if (!counts) return region ? false : new WebAssembly.Module(bytes);
  const t = performance.now();
  const { a, key } = fingerprint(bytes);
  const prev = Atomics.exchange(table, a & slots - 1, key | BigInt(cpu));
  const duplicate = !!prev && prev >> 4n === key >> 4n;
  const other = duplicate && Number(prev & 15n) !== cpu;
  counts[0]++;
  counts[1] += bytes.length;
  if (duplicate) counts[other ? 3 : 2]++;
  if (limit) {
    const old = cache.get(key);
    if (old && equal(old.bytes, bytes)) {
      counts[4]++;
      if (old.remote) counts[9]++;
      if (old.opfs) counts[18]++;
      cache.delete(key);
      cache.set(key, old);
      maybeRecord(old);
      counts[5] += Math.round((performance.now() - t) * 1e3);
      lastEntry = old;
      return old.exportName && old.exportName !== "f" ? { module: old.module, exportName: old.exportName } : old.module;
    }
  }
  const shard = asyncPorts.length ? shardForKey(key, asyncPorts.length) : 0;
  const targetPort = asyncPorts.length ? asyncPorts[shard] : null;
  const rawMinBytes = isTouchActive() ? shared.asyncTouchMinBytes : shared.asyncMinBytes;
  const minBytes = region ? Math.max(64, Math.floor(rawMinBytes / 5)) : rawMinBytes;
  const emitterReady = !region || shared.emitterStamps && bytes.length >= 8 && Atomics.load(shared.emitterStamps, shard) >>> 0 === stampOf(bytes);
  const room = asyncInFlight < 128 || shared.bgBootSkip && cpu >= firstBgCpu;
  if (shared.asyncJit && targetPort && asyncInstaller && emitterReady && bytes.length >= minBytes && room) {
    const keep2 = shared.words && owned && bytes.buffer instanceof ArrayBuffer && bytes.byteLength === bytes.buffer.byteLength;
    const keptBytes2 = keep2 ? bytes : bytes.slice();
    const lookupMs = performance.now() - t;
    const hot = duplicate || keptBytes2.length >= (region ? 1200 : 6144);
    let sent = true;
    try {
      targetPort.postMessage({ t: "compile", slot, gen, key, bytes: keptBytes2, hot, other, keep: !!(flags & 2), ...shared.fgPrio && { fg: foregroundCpu(cpu) } }, [keptBytes2.buffer]);
    } catch {
      sent = false;
    }
    if (sent) {
      counts[5] += Math.round(lookupMs * 1e3);
      counts[13]++;
      asyncInFlight++;
      noteSlot(slot, 0);
      return null;
    }
  }
  if (region) {
    counts[0]--;
    counts[1] -= bytes.length;
    counts[5] += Math.round((performance.now() - t) * 1e3);
    return false;
  }
  const keep = shared.words && owned && bytes.buffer instanceof ArrayBuffer && bytes.byteLength === bytes.buffer.byteLength;
  const keptBytes = keep ? bytes : bytes.slice();
  const start = performance.now();
  counts[5] += Math.round((start - t) * 1e3);
  const module = new WebAssembly.Module(colorHere(keptBytes, key));
  counts[6] += Math.round((performance.now() - start) * 1e3);
  if (limit && keptBytes.length <= limit) {
    const entry = { key, bytes: keptBytes, module };
    remember(key, entry);
    if (other) for (const peer of peers.values()) offer(peer, entry);
  }
  if (duplicate || keptBytes.length >= 6144) maybeRecord({ key, bytes: keptBytes });
  lastEntry = { key };
  return module;
}

// vendor/js/core/console-ring.ts
var HEAD = 0;
var TAIL = 1;
var WAITING = 2;
var SPACE = 3;
var CLOSED = 4;
var LOCK = 5;
var BATCH = 6;
var BATCHES = 7;
var DROPPED = 8;
var TAKEN = 9;
var CTL_BYTES = 64;
var RING_BYTES = 1 << 18;
var MAX_BATCHES = 16;
var STALL_MS = 50;
var ConsoleRing = class {
  buffer;
  ctl;
  #words;
  #data;
  #cap;
  /** The largest record (a quarter of the ring); a longer write is split. */
  #maxRecord;
  /** WAITING 2 wakes the reader once this much waits (an eighth of the ring). */
  #lazyBytes;
  /** "post": TAKEN when this thread last waited for CPU 0's host in vain (it drops without waiting until TAKEN moves). */
  #stalledAt = -1;
  constructor(buffer) {
    this.buffer = buffer;
    this.#cap = buffer.byteLength - CTL_BYTES;
    if (this.#cap <= 0 || this.#cap & this.#cap - 1) throw new Error(`console ring: bad size ${buffer.byteLength}`);
    this.ctl = new Int32Array(buffer, 0, CTL_BYTES / 4);
    this.#words = new Int32Array(buffer, CTL_BYTES, this.#cap / 4);
    this.#data = new Uint8Array(buffer, CTL_BYTES, this.#cap);
    this.#maxRecord = this.#cap >> 2;
    this.#lazyBytes = this.#cap >> 3;
  }
  get closed() {
    return Atomics.load(this.ctl, CLOSED) !== 0;
  }
  /** Bytes dropped so far (DROPPED). */
  get dropped() {
    return Atomics.load(this.ctl, DROPPED);
  }
  /** Bytes in the ring (committed or not). Racy, for heuristics. */
  get used() {
    return this.ctl[HEAD] - this.ctl[TAIL] | 0;
  }
  /** Nothing reserved and no batch on its way to the reader. */
  get quiet() {
    const c = this.ctl;
    return Atomics.load(c, HEAD) === Atomics.load(c, TAIL) && Atomics.load(c, BATCHES) === 0;
  }
  /** Anything reserved since the reader last took (a plain read: at worst stale, as the poll it serves). */
  get pending() {
    return this.ctl[HEAD] !== this.ctl[TAIL];
  }
  /**
   * Put src[p, p + len) in as one record (at most a quarter of the ring). False if it
   * does not fit (nothing written).
   */
  tryWrite(src2, p, len) {
    const c = this.ctl, cap = this.#cap;
    const need = 4 + (len + 3 & ~3);
    let head = Atomics.load(c, HEAD);
    let used;
    for (; ; ) {
      used = (head - Atomics.load(c, TAIL) | 0) + need;
      if (used > cap) return false;
      const was = Atomics.compareExchange(c, HEAD, head, head + need | 0);
      if (was === head) break;
      head = was;
    }
    const mask = cap - 1;
    const at2 = head + 4 & mask;
    const first = Math.min(len, cap - at2);
    this.#data.set(src2.subarray(p, p + first), at2);
    if (len > first) this.#data.set(src2.subarray(p + first, p + len), 0);
    Atomics.store(this.#words, (head & mask) >> 2, len);
    const w = Atomics.load(c, WAITING);
    if (w !== 0 && (w === 1 || used >= this.#lazyBytes)) this.kick(w);
    return true;
  }
  /** Whether the record at TAIL is committed. */
  committedAtTail() {
    const c = this.ctl;
    const tail = Atomics.load(c, TAIL);
    return tail !== Atomics.load(c, HEAD) && Atomics.load(this.#words, (tail & this.#cap - 1) >> 2) !== 0;
  }
  /** Wake a waiting reader (WAITING `w`, or whatever it is). */
  kick(w = Atomics.load(this.ctl, WAITING)) {
    if (w !== 0 && Atomics.compareExchange(this.ctl, WAITING, w, 0) === w) Atomics.notify(this.ctl, WAITING);
  }
  /**
   * Write src[p, p + len), splitting what is longer than a record; a full
   * ring does as `full` says (top of this file). `sink` gets the batches
   * taken out ("post", "take"). Returns the bytes dropped.
   */
  write(src2, p, len, full, sink) {
    if (Atomics.load(this.ctl, CLOSED)) return len;
    for (let off = 0; off < len; ) {
      const n = Math.min(len - off, this.#maxRecord);
      if (!this.tryWrite(src2, p + off, n) && !(full === "wait" ? this.#waitWrite(src2, p + off, n) : this.#takeWrite(src2, p + off, n, sink, full === "post"))) {
        Atomics.add(this.ctl, DROPPED, len - off);
        return len - off;
      }
      off += n;
    }
    return 0;
  }
  /** "wait": block until the reader makes room (false: closed). Only a thread that may block calls this. */
  #waitWrite(src2, p, len) {
    const c = this.ctl;
    Atomics.add(c, SPACE, 1);
    try {
      for (; ; ) {
        if (Atomics.load(c, CLOSED)) return false;
        const tail = Atomics.load(c, TAIL);
        if (this.tryWrite(src2, p, len)) return true;
        this.kick();
        Atomics.wait(c, TAIL, tail, 100);
      }
    } finally {
      Atomics.sub(c, SPACE, 1);
    }
  }
  /**
   * "post" and "take": take the records out and hand them to `sink` as one
   * batch, then write (false: dropped). `post`: the sink posts it to the
   * reader (counted in BATCHES).
   */
  #takeWrite(src2, p, len, sink, post) {
    const c = this.ctl;
    for (let idle = 0; ; ) {
      if (Atomics.load(c, CLOSED)) return false;
      if (this.tryWrite(src2, p, len)) return true;
      if (post && Atomics.load(c, BATCHES) >= MAX_BATCHES) {
        const taken = Atomics.load(c, TAKEN);
        if (taken === this.#stalledAt) return false;
        const deadline = performance.now() + STALL_MS;
        let left = STALL_MS;
        while (Atomics.load(c, TAKEN) === taken && left > 0 && !Atomics.load(c, CLOSED)) {
          Atomics.wait(c, TAKEN, taken, left);
          left = deadline - performance.now();
        }
        if (Atomics.load(c, TAKEN) === taken) {
          this.#stalledAt = taken;
          return false;
        }
        continue;
      }
      const b = this.take(true);
      if (b) {
        if (post) Atomics.add(c, BATCHES, 1);
        sink(b);
        idle = 0;
        continue;
      }
      if (++idle > 200) return false;
      Atomics.wait(c, CLOSED, 0, 0.1);
    }
  }
  /** CPU 0's host took a posted batch. */
  batchTaken() {
    Atomics.sub(this.ctl, BATCHES, 1);
    Atomics.add(this.ctl, TAKEN, 1);
    Atomics.notify(this.ctl, TAKEN);
  }
  /**
   * Take every committed record, in order, as one chunk with a batch
   * number; null if there is none or another thread is taking (`spin`:
   * wait for it instead, briefly).
   */
  take(spin = false) {
    const c = this.ctl;
    for (let i = 0; Atomics.compareExchange(c, LOCK, 0, 1) !== 0; i++) {
      if (!spin || i > 100) return null;
      Atomics.wait(c, LOCK, 1, 1);
    }
    try {
      const cap = this.#cap, mask = cap - 1, words = this.#words, data = this.#data;
      const tail0 = Atomics.load(c, TAIL), head = Atomics.load(c, HEAD);
      let tail = tail0, total2 = 0;
      while (tail !== head) {
        const len = Atomics.load(words, (tail & mask) >> 2);
        if (!len) break;
        total2 += len;
        tail = tail + 4 + (len + 3 & ~3) | 0;
      }
      if (tail === tail0) return null;
      const out = new Uint8Array(total2);
      for (let t = tail0, o = 0; t !== tail; ) {
        const len = words[(t & mask) >> 2];
        const at2 = t + 4 & mask;
        const first = Math.min(len, cap - at2);
        out.set(data.subarray(at2, at2 + first), o);
        if (len > first) out.set(data.subarray(0, len - first), o + first);
        o += len;
        t = t + 4 + (len + 3 & ~3) | 0;
      }
      const a = tail0 & mask, n = tail - tail0 | 0;
      if (a + n <= cap) data.fill(0, a, a + n);
      else {
        data.fill(0, a);
        data.fill(0, 0, a + n - cap);
      }
      const seq = Atomics.add(c, BATCH, 1);
      Atomics.store(c, TAIL, tail);
      if (Atomics.load(c, SPACE) > 0) Atomics.notify(c, TAIL);
      return { seq, bytes: out };
    } finally {
      Atomics.store(c, LOCK, 0);
      Atomics.notify(c, LOCK);
    }
  }
  /** The session ended: drop later writes, release waiting writers. */
  close() {
    Atomics.store(this.ctl, CLOSED, 1);
    Atomics.notify(this.ctl, TAIL);
    Atomics.notify(this.ctl, TAKEN);
    this.kick();
  }
};

// vendor/js/core/jit.ts
var MIRROR_KEYS = [
  "compiled",
  "live",
  "maxLive",
  "freed",
  "failed",
  "compileMs",
  "bytes",
  "collected",
  "retained",
  "maxRetained",
  "gcNudges",
  "refused",
  "maxCompileMs"
];
var JIT_MIRROR_WORDS = 2 + MIRROR_KEYS.length + 1;
var CAP_AVAILABLE = 1;
var CAP_MEM32 = 2;
var CAP_SHARED = 8;
var CAP_TABLE = 16;
var CAP_SIMD = 32;
var SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
function jitSimd() {
  try {
    return WebAssembly.validate(SIMD_PROBE);
  } catch {
    return false;
  }
}
var CAP_FMA = 64;
function fmaBody(t, op) {
  const splat = t === 124 ? 20 : 19, lane = t === 124 ? 33 : 31;
  const b = [0, 32, 0, 253, splat, 32, 1, 253, splat, 32, 2, 253, splat, 253, op, 2, 253, lane, 0, 11];
  return [b.length, ...b];
}
var FMA_PROBE = new Uint8Array([
  0,
  97,
  115,
  109,
  1,
  0,
  0,
  0,
  1,
  15,
  2,
  96,
  3,
  124,
  124,
  124,
  1,
  124,
  96,
  3,
  125,
  125,
  125,
  1,
  125,
  3,
  5,
  4,
  0,
  0,
  1,
  1,
  7,
  17,
  4,
  1,
  97,
  0,
  0,
  1,
  98,
  0,
  1,
  1,
  99,
  0,
  2,
  1,
  100,
  0,
  3,
  10,
  85,
  4,
  ...fmaBody(124, 135),
  ...fmaBody(124, 136),
  ...fmaBody(125, 133),
  ...fmaBody(125, 134)
]);
function jitFma() {
  try {
    const { a, b, c, d } = new WebAssembly.Instance(new WebAssembly.Module(FMA_PROBE)).exports;
    const x = 1 + 2 ** -27, y = 1 + 2 ** -26, fx = 1 + 2 ** -12, fy = 1 + 2 ** -11;
    return a(x, x, -y) === 2 ** -54 && b(x, x, y) === -(2 ** -54) && c(fx, fx, -fy) === 2 ** -24 && d(fx, fx, fy) === -(2 ** -24);
  } catch {
    return false;
  }
}
var CAP_TAIL = 128;
var CAP_V2 = 256;
var CAP_CHAIN = 512;
var TAIL_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 6, 1, 4, 0, 18, 0, 11]);
function jitTail() {
  const g = globalThis;
  const ua = g.navigator?.userAgent ?? "";
  const pin = globalThis.KW_JIT_TAIL ?? hostEnv("KW_JIT_TAIL");
  if (pin === "0") return false;
  if (pin !== "1" && (g.Bun !== void 0 || /AppleWebKit/.test(ua) && /Mobile\//.test(ua) && !/Chrome\/|Chromium\/|Edg\/|Firefox\//.test(ua))) return false;
  try {
    return WebAssembly.validate(TAIL_PROBE);
  } catch {
    return false;
  }
}
function hostEnv(name) {
  return globalThis.process?.env?.[name];
}
var CAP_WIDE_MUL = 1024;
var WIDE_MUL_PROBE = new Uint8Array([
  0,
  97,
  115,
  109,
  1,
  0,
  0,
  0,
  1,
  4,
  1,
  96,
  0,
  0,
  3,
  2,
  1,
  0,
  10,
  20,
  1,
  18,
  0,
  66,
  0,
  66,
  0,
  252,
  21,
  26,
  26,
  66,
  0,
  66,
  0,
  252,
  22,
  26,
  26,
  11
]);
function jitWideMul() {
  try {
    return WebAssembly.validate(WIDE_MUL_PROBE);
  } catch {
    return false;
  }
}
var WARM = 1;
var MAX_MODULE = 1 << 20;
var MAX_LOGGED = 5;
var KWEMU_STATS_WORDS = 11 + 192 + 2 + 192 + 40 + 64 + 3 * 256;
var KW_CPU_ICOUNT = 32;
var COST_SLOW_US_PER_KIB = 68;
var COST_NORMAL_US_PER_KIB = 54;
var COST_MIN_COMPILES = 64;
var RETAINED_NUDGE = 256;
var RETAINED_LIMIT = 2048;
var NUDGE_BYTES = 64 << 20;
var NUDGE_MAX = 2 ** 32;
var NUDGE_PATIENCE_MS = 250;
var JitHost = class {
  stats;
  #opts;
  #table;
  #big = false;
  /** slot -> the function it held before its first compile (kwemu's stub). */
  #saved = /* @__PURE__ */ new Map();
  #asyncGen = /* @__PURE__ */ new Map();
  #asyncPending = /* @__PURE__ */ new Map();
  #liveInst = /* @__PURE__ */ new WeakMap();
  #slotRec = /* @__PURE__ */ new Map();
  #logged = 0;
  /** Collected-module counter, or undefined when the engine has no FinalizationRegistry. */
  #fin;
  #nudgeAt;
  #limit;
  #nudgeBytes = NUDGE_BYTES;
  /** When, and at which `collected` count, the prompt size was last reconsidered. */
  #nudgeCheckAt = 0;
  #nudgeCheckCollected = 0;
  /** -Dkwemu-stats kernels: the stats-only exports, and the emit buffer of the first compile. */
  #debugStats;
  #cpuOfBuf;
  /** The engine compiles SIMD (asked once, at the first kw_host_jit_caps). */
  #simd;
  /** Its relaxed multiply-adds are fused (asked like #simd). */
  #fma;
  /** The engine has cheap tail calls (asked once, like #simd). */
  #tail;
  /** The engine compiles wide multiply (asked once, like #simd). */
  #wideMul;
  #buf;
  /** The compiles were judged slow (COST_SLOW_US_PER_KIB). */
  #slow = false;
  constructor(opts) {
    this.#opts = opts;
    const enabled = opts.enabled !== false && typeof WebAssembly === "object" && typeof WebAssembly.Module === "function" && typeof WebAssembly.Instance === "function";
    const tracked = typeof FinalizationRegistry === "function";
    this.stats = {
      enabled,
      requested: false,
      compiled: 0,
      live: 0,
      maxLive: 0,
      freed: 0,
      failed: 0,
      compileMs: 0,
      maxCompileMs: 0,
      bytes: 0,
      collected: tracked ? 0 : -1,
      retained: tracked ? 0 : -1,
      maxRetained: tracked ? 0 : -1,
      gcNudges: 0,
      refused: 0
    };
    if (tracked) this.#fin = new FinalizationRegistry(() => this.#collected());
    this.#nudgeAt = opts.retainedNudge ?? RETAINED_NUDGE;
    this.#limit = opts.retainedLimit ?? RETAINED_LIMIT;
    this.#publish();
  }
  /** Copy the counters to the mirror, if any. */
  #publish() {
    const m = this.#opts.mirror;
    if (!m) return;
    const st = this.stats;
    m[0] = st.enabled ? 1 : 0;
    m[1] = st.requested ? 1 : 0;
    MIRROR_KEYS.forEach((k, i) => m[2 + i] = st[k]);
    m[JIT_MIRROR_WORDS - 1] = this.#buf ?? 0;
  }
  /** Bind to the kernel instance's function table; call after instantiation, before _start. */
  attach(exports) {
    const t = exports.__indirect_function_table;
    this.#table = t instanceof WebAssembly.Table ? t : void 0;
    this.#big = typeof this.#table?.length === "bigint";
    const ds = exports.kw_debug_stats, cb = exports.kw_debug_cpu_of_jit_buf;
    this.#debugStats = typeof ds === "function" ? ds : void 0;
    this.#cpuOfBuf = typeof cb === "function" ? cb : void 0;
    this.#buf = void 0;
    attachAsyncInstaller(
      (slot, gen, module, exportName = "f") => this.#installAsync(slot, gen, module, exportName),
      (entries, module) => this.#swapPackedAsync(entries, module),
      (slot, gen) => this.#failAsync(slot, gen)
    );
  }
  /**
   * The compile a slot waits for failed. Stop waiting: kwemu interprets the block through the stub, or keeps
   * running the code it was growing, until it compiles into the slot again or frees it. #saved stays for that.
   * Without a slot: every one that waits.
   */
  #failAsync(slot, gen) {
    if (slot === void 0) {
      for (const [waiting, pend] of [...this.#asyncPending]) this.#failAsync(waiting, pend.gen);
      return;
    }
    if (this.#asyncPending.get(slot)?.gen !== gen) return;
    this.#asyncPending.delete(slot);
    this.stats.failed++;
    this.#warn("async compile into slot " + slot + " failed");
    this.#publish();
  }
  #releaseSlotRec(slot) {
    const old = this.#slotRec.get(slot);
    if (!old) return;
    this.#slotRec.delete(slot);
    if (--old.refs === 0) {
      this.#liveInst.delete(old.mod);
      this.#freed();
    }
  }
  #acquireInst(module, mem, table2) {
    let rec = this.#liveInst.get(module);
    if (!rec) {
      const inst = new WebAssembly.Instance(module, { env: { memory: mem, table: table2 } });
      rec = { inst, refs: 0, mod: module };
      this.#liveInst.set(module, rec);
      this.#fin?.register(inst, 0);
    }
    return rec;
  }
  #installAsync(slot, gen, module, exportName = "f") {
    const pend = this.#asyncPending.get(slot);
    if (!pend || pend.gen !== gen || !this.#table || !this.stats.enabled) return false;
    let rec;
    try {
      const mem = this.#opts.memory();
      rec = this.#acquireInst(module, mem, this.#table);
      const f = rec.inst.exports[exportName];
      if (typeof f !== "function") throw new Error("the module exports no function " + exportName);
      if (pend.flags & WARM && true) f(0n, 0n, 0n, 0n);
      this.#table.set(this.#big ? BigInt(slot) : slot, f);
      rec.refs++;
      this.#releaseSlotRec(slot);
      this.#slotRec.set(slot, rec);
      this.#asyncPending.delete(slot);
      return true;
    } catch {
      if (rec && rec.refs === 0) {
        this.#liveInst.delete(module);
        this.#freed();
      }
      this.#failAsync(slot, gen);
      return false;
    }
  }
  /**
   * Point live slots at the same code inside a super-module; returns how many moved. A slot that was
   * freed, overwritten or is being recompiled since the pack was planned keeps what it has.
   */
  #swapPackedAsync(entries, module) {
    const table2 = this.#table;
    if (!table2 || !this.stats.enabled) return 0;
    let rec;
    let swapped = 0;
    try {
      for (const { slot, gen, key, exportName } of entries) {
        const old = this.#slotRec.get(slot);
        if (!old || this.#asyncGen.get(slot) !== gen || slotKey(slot) !== key || this.#asyncPending.has(slot)) continue;
        rec ??= this.#acquireInst(module, this.#opts.memory(), table2);
        const f = rec.inst.exports[exportName];
        if (typeof f !== "function" || old === rec) continue;
        table2.set(this.#big ? BigInt(slot) : slot, f);
        rec.refs++;
        this.#releaseSlotRec(slot);
        this.#slotRec.set(slot, rec);
        swapped++;
      }
    } catch {
    }
    if (rec?.refs === 0) {
      this.#liveInst.delete(module);
      this.#freed();
    }
    this.#publish();
    return swapped;
  }
  /**
   * kwemu's counters, if the kernel exports them (-Dkwemu-stats) and has
   * compiled a block (that is how the cpu is found). It writes the emit
   * buffer, which is free outside kw_host_jit_compile, so any call from
   * JavaScript is safe.
   */
  kwemuStats(of = this.#buf) {
    if (!this.#debugStats || !this.#cpuOfBuf || this.#buf === void 0 || of === void 0) return void 0;
    const cpu2 = this.#cpuOfBuf(BigInt(of));
    this.#debugStats(cpu2, BigInt(this.#buf));
    const v = new DataView(this.#opts.memory().buffer);
    const words = [];
    for (let i = 0; i < KWEMU_STATS_WORDS; i++) words.push(Number(v.getBigUint64(this.#buf + 8 * i, true)));
    return { icount: Number(v.getBigUint64(Number(cpu2) + KW_CPU_ICOUNT, true)), words };
  }
  /** The three `unkernel` imports. */
  imports() {
    return {
      kw_host_jit_caps: () => this.caps(),
      kw_host_jit_compile: (ptr, len, slot, flags) => this.compile(ptr, len, slot, flags ?? 0),
      kw_host_jit_free: (slot) => this.free(slot)
    };
  }
  caps() {
    this.stats.requested = true;
    this.#publish();
    if (!this.stats.enabled) return 0;
    if (!this.#table) {
      this.#warn("the kernel exports no __indirect_function_table; JIT off");
      return 0;
    }
    const shared2 = !(this.#opts.memory().buffer instanceof ArrayBuffer);
    this.#simd ??= jitSimd();
    this.#fma ??= this.#simd && jitFma();
    this.#tail ??= jitTail();
    this.#wideMul ??= jitWideMul();
    const v2 = this.#tail && false, chain = this.#tail && hostEnv("KW_JIT_CHAIN") !== "0";
    return CAP_AVAILABLE | (this.#opts.memory64() ? 0 : CAP_MEM32) | (shared2 ? CAP_SHARED : 0) | CAP_TABLE | (this.#simd ? CAP_SIMD : 0) | (this.#fma ? CAP_FMA : 0) | (this.#tail ? CAP_TAIL : 0) | (v2 ? CAP_V2 : 0) | (chain ? CAP_CHAIN : 0) | (this.#wideMul ? CAP_WIDE_MUL : 0) | 2048;
  }
  compile(ptr, len, slot, flags = 0) {
    const st = this.stats;
    if (st.retained >= this.#nudgeAt && (!isTouchActive() || st.retained >= this.#limit >> 1)) this.#nudge();
    if (st.retained >= this.#limit) {
      if (st.refused++ === 0) this.#opts.log?.(`[jit] ${st.retained} freed modules not collected by the engine yet; refusing compiles until it catches up`);
      this.#publish();
      return -1;
    }
    const t0 = performance.now();
    try {
      const table2 = this.#table;
      if (!st.enabled || !table2) throw new Error("JIT not enabled");
      if (!this.#validSlot(slot)) throw new Error(`bad slot ${slot}`);
      const p = Number(ptr), n = Number(len);
      this.#buf ??= p;
      const mem = this.#opts.memory();
      if (!(n > 0 && n <= MAX_MODULE && p >= 0 && p + n <= mem.buffer.byteLength)) throw new Error(`bad module range ${p}+${n}`);
      const view = new Uint8Array(mem.buffer, p, n);
      const gen = (this.#asyncGen.get(slot) ?? 0) + 1;
      const idx = this.#big ? BigInt(slot) : slot;
      const compiledRes = compileOrDefer(mem.buffer instanceof ArrayBuffer ? view : view.slice(), !(mem.buffer instanceof ArrayBuffer), slot, gen, flags);
      if (compiledRes === false) {
        return -1;
      }
      this.#asyncGen.set(slot, gen);
      if (compiledRes === null) {
        if (!(flags & 2)) {
          if (this.#saved.has(slot)) {
            table2.set(idx, this.#saved.get(slot));
            this.#releaseSlotRec(slot);
          } else {
            this.#saved.set(slot, table2.get(idx));
          }
        } else if (!this.#saved.has(slot)) {
          this.#saved.set(slot, table2.get(idx));
        }
        this.#asyncPending.set(slot, { gen, flags });
        st.compiled++;
        st.bytes += n;
        return 0;
      }
      this.#asyncPending.delete(slot);
      const module = compiledRes instanceof WebAssembly.Module ? compiledRes : compiledRes.module;
      const exportName = compiledRes instanceof WebAssembly.Module ? "f" : compiledRes.exportName;
      const rec = this.#acquireInst(module, mem, table2);
      const f = rec.inst.exports[exportName];
      if (typeof f !== "function") {
        if (rec.refs === 0) {
          this.#liveInst.delete(module);
          this.#freed();
        }
        throw new Error("the module exports no function " + exportName);
      }
      try {
        if (flags & WARM) f(0n, 0n, 0n, 0n);
      } catch (e) {
        if (rec.refs === 0) {
          this.#liveInst.delete(module);
          this.#freed();
        }
        throw e;
      }
      const prev = table2.get(idx);
      rec.refs++;
      this.#releaseSlotRec(slot);
      this.#slotRec.set(slot, rec);
      table2.set(idx, f);
      noteSlot(slot, gen);
      if (!this.#saved.has(slot)) this.#saved.set(slot, prev);
      st.compiled++;
      st.bytes += n;
      return this.#cost();
    } catch (e) {
      st.failed++;
      this.#warn(`compile into slot ${slot} failed: ${e?.message ?? e}`);
      return -1;
    } finally {
      const ms = performance.now() - t0;
      st.compileMs += ms;
      if (ms > st.maxCompileMs) st.maxCompileMs = ms;
      st.live = this.#saved.size;
      if (st.live > st.maxLive) st.maxLive = st.live;
      this.#publish();
    }
  }
  /**
   * kw_host_jit_compile's result for a compile that worked: 0 (no opinion)
   * for the first COST_MIN_COMPILES, then 2 while compiles are slow, else 1
   * (with hysteresis, so the threshold does not flip on noise), or what
   * KW_JIT_COST says.
   */
  #cost() {
    const pin = hostEnv("KW_JIT_COST");
    if (pin === "1" || pin === "2") return Number(pin);
    const st = this.stats;
    if (st.compiled < COST_MIN_COMPILES || st.bytes <= 0) return 0;
    const us = st.compileMs * 1e3 / (st.bytes / 1024);
    this.#slow = us >= (this.#slow ? COST_NORMAL_US_PER_KIB : COST_SLOW_US_PER_KIB);
    return this.#slow ? 2 : 1;
  }
  free(slot) {
    try {
      const orig = this.#saved.get(slot);
      if (!this.#saved.has(slot) || !this.#table) throw new Error(`free of slot ${slot}, which holds no compiled block`);
      this.#asyncGen.set(slot, (this.#asyncGen.get(slot) ?? 0) + 1);
      this.#asyncPending.delete(slot);
      noteSlot(slot, 0);
      this.#table.set(this.#big ? BigInt(slot) : slot, orig);
      this.#saved.delete(slot);
      this.#releaseSlotRec(slot);
    } catch (e) {
      this.stats.failed++;
      this.#warn(e?.message ?? String(e));
    } finally {
      this.stats.live = this.#saved.size;
      this.#publish();
    }
  }
  #freed() {
    const st = this.stats;
    st.freed++;
    if (!this.#fin) return;
    st.retained = st.freed - st.collected;
    if (st.retained > st.maxRetained) st.maxRetained = st.retained;
  }
  #collected() {
    const st = this.stats;
    st.collected++;
    st.retained = Math.max(0, st.freed - st.collected);
    this.#publish();
  }
  /** Make the engine count a large allocation towards its next garbage collection. */
  #nudge() {
    const now = performance.now();
    if (this.stats.collected !== this.#nudgeCheckCollected) {
      this.#nudgeCheckCollected = this.stats.collected;
      this.#nudgeCheckAt = now;
    } else if (now - this.#nudgeCheckAt >= NUDGE_PATIENCE_MS) {
      if (this.#nudgeCheckAt > 0 && this.#nudgeBytes < NUDGE_MAX) this.#nudgeBytes *= 2;
      this.#nudgeCheckAt = now;
    }
    try {
      const ab = new ArrayBuffer(this.#nudgeBytes);
      ab.transfer?.(0);
      this.stats.gcNudges++;
    } catch {
      if (this.#nudgeBytes > 1 << 20) this.#nudgeBytes >>= 1;
    }
  }
  /** An existing, non-null table entry that is not slot 0 (the null function). */
  #validSlot(slot) {
    const table2 = this.#table;
    if (!Number.isInteger(slot) || slot <= 0 || slot >= Number(table2.length)) return false;
    return this.#saved.has(slot) || typeof table2.get(this.#big ? BigInt(slot) : slot) === "function";
  }
  #warn(msg) {
    if (this.#logged >= MAX_LOGGED) return;
    this.#logged++;
    this.#opts.log?.(`[jit] ${msg}${this.#logged === MAX_LOGGED ? " (further JIT messages suppressed)" : ""}`);
  }
};

// vendor/js/core/wasi.ts
var ERRNO = {
  SUCCESS: 0,
  AGAIN: 6,
  BADF: 8,
  INVAL: 28,
  NOENT: 44,
  NOTDIR: 54,
  NOTSUP: 58,
  ROFS: 69
};
var encoder = new TextEncoder();
var decoder = new TextDecoder();
function never() {
  return new Promise(() => {
  });
}
var STACK_DROPPED = /* @__PURE__ */ Symbol("unkernel stack dropped");
function stackDropped() {
  return Promise.reject(STACK_DROPPED);
}
function dropStack(resumers, task) {
  const resume = resumers.get(task);
  if (!resume) return;
  resumers.delete(task);
  resume(stackDropped());
}
var yieldChannel;
var yieldWaiters = [];
function yieldToEventLoop() {
  if (typeof setImmediate === "function") return new Promise((r) => setImmediate(r));
  if (!yieldChannel) {
    const ch = new MessageChannel();
    const port1 = ch.port1;
    port1.onmessage = () => {
      const r = yieldWaiters.shift();
      if (!yieldWaiters.length) port1.unref?.();
      r?.();
    };
    port1.unref?.();
    ch.port2.unref?.();
    yieldChannel = ch;
  }
  return new Promise((r) => {
    if (yieldWaiters.push(r) === 1) yieldChannel.port1.ref?.();
    yieldChannel.port2.postMessage(0);
  });
}

// vendor/js/core/output.ts
var OUTPUT_BACKLOG = 1 << 20;
function errorText(e) {
  const err = e;
  if (err === null || typeof err !== "object") return String(e);
  const head = `${typeof err.name === "string" && err.name ? err.name : "Error"}: ${typeof err.message === "string" ? err.message : ""}`;
  const stack = typeof err.stack === "string" ? err.stack : "";
  if (!stack) return head;
  return typeof err.message === "string" && err.message && stack.includes(err.message) ? stack : `${head}
${stack}`;
}

// vendor/js/core/cpu.ts
var CLOCK_REALTIME = 0;
var CLOCK_THREAD_CPUTIME = 3;
var IPI_STOP = 1 << 26;
async function runCpu(init, port) {
  const { cpu: cpu2, memory, module, clock } = init;
  const i32 = new Int32Array(memory.buffer);
  const stopCpu0 = () => {
    if (!init.irqWord0) return;
    Atomics.or(i32, init.irqWord0 >> 2, IPI_STOP);
    Atomics.notify(i32, init.irqWord0 >> 2);
  };
  const fatal = (msg) => {
    port.post({ t: "fatal", msg: `CPU ${cpu2}: ${msg}` });
    if (!init.go || Atomics.compareExchange(init.go, 0, 0, 2) !== 0) stopCpu0();
  };
  if (typeof WebAssembly.Suspending !== "function" || typeof WebAssembly.promising !== "function") {
    fatal("this thread has no JSPI (WebAssembly.Suspending / WebAssembly.promising)");
    return;
  }
  if (!init.initFlag || Atomics.load(i32, init.initFlag >> 2) !== 2) {
    fatal(`the data-segment flag at ${init.initFlag} is not 2: a new instance would initialise the memory again`);
    return;
  }
  const u8View = new Uint8Array(memory.buffer);
  const dvView = new DataView(memory.buffer);
  const u8 = () => u8View;
  const dv = () => dvView;
  const resumers = /* @__PURE__ */ new Map();
  const ring = new ConsoleRing(init.console);
  const postBatch = (b) => port.post({ t: "out", seq: b.seq, bytes: b.bytes }, [b.bytes.buffer]);
  let exited = false;
  let retFromFork;
  const trap = (e) => {
    if (exited || e === STACK_DROPPED) return;
    exited = true;
    port.post({ t: "trap", error: `CPU ${cpu2}: ${errorText(e)}` });
    stopCpu0();
  };
  const wasi = {
    clock_time_get(id, _precision, time) {
      if (id === CLOCK_REALTIME) {
        dv().setBigUint64(time, BigInt(Date.now()) * 1000000n, true);
        return ERRNO.SUCCESS;
      }
      if (id > CLOCK_THREAD_CPUTIME) return ERRNO.INVAL;
      const ns = Math.round((performance.timeOrigin + performance.now() - (clock ? clock[0] : init.epochMs)) * 1e6);
      const v = dv();
      v.setUint32(time, ns >>> 0, true);
      v.setUint32(time + 4, Math.floor(ns / 4294967296), true);
      return ERRNO.SUCCESS;
    },
    random_get(buf, len) {
      const m = u8();
      for (let off = 0; off < len; off += 65536) {
        const n = Math.min(len - off, 65536);
        m.set(crypto.getRandomValues(new Uint8Array(n)), buf + off);
      }
      return ERRNO.SUCCESS;
    },
    // The console (1) into the shared ring, in the kernel's order; panic text (2) to CPU 0's host.
    fd_write(fd, iovs, n, nwritten) {
      if (fd !== 1 && fd !== 2) return ERRNO.BADF;
      const v = dv(), m = u8();
      let total2 = 0;
      for (let i = 0; i < n; i++) {
        const p = v.getUint32(iovs + 8 * i, true), len = v.getUint32(iovs + 8 * i + 4, true);
        if (!len) continue;
        if (fd === 1) ring.write(m, p, len, init.consoleFull, postBatch);
        else port.post({ t: "err", bytes: m.slice(p, p + len) });
        total2 += len;
      }
      v.setUint32(nwritten, total2, true);
      return ERRNO.SUCCESS;
    },
    // (JSPI) Every CPU yields to its host now and then (traps.c, every
    // 20 ms of user code): this thread's event loop runs the engine's
    // housekeeping there, which nothing else would let it do (the
    // thread idles in the kernel itself). V8 collects the JIT's freed
    // modules only then: finalizers and the collector's last pass
    // are tasks, and without them the JIT host saw nothing collected,
    // prompted collections with ever larger allocations (one stalled
    // this CPU for 0.58 s) and would have refused to compile.
    sched_yield: new WebAssembly.Suspending(() => {
      if (exited) return never();
      return yieldToEventLoop().then(() => exited ? never() : ERRNO.SUCCESS);
    }),
    proc_exit: new WebAssembly.Suspending((code) => {
      if (!exited) {
        exited = true;
        port.post({ t: "exit", code });
        stopCpu0();
      }
      return never();
    })
  };
  const jit = new JitHost({
    enabled: init.jit,
    memory: () => memory,
    memory64: () => init.memory64,
    mirror: init.jitMirror,
    log: (msg) => port.post({ t: "log", msg: `CPU ${cpu2}: ${msg}` })
  });
  const unkernel = {
    wasm_init_flag: () => BigInt(init.initFlag),
    wasm_cpu_count: () => init.cpus,
    wasm_cpu_start: () => -38,
    // ENOSYS: only CPU 0 starts CPUs
    ...jit.imports(),
    // A task started on a fresh stack on another CPU: its old one here never runs again.
    wasm_stack_drop(task) {
      dropStack(resumers, task);
    },
    wasm_dump_stacktrace(buf, max) {
      const s = new TextEncoder().encode(new Error().stack ?? "");
      const n = Math.min(s.length, Number(max) - 1);
      u8().set(s.subarray(0, n), Number(buf));
      u8()[Number(buf) + n] = 0;
    },
    // (JSPI) Park prev, run next, as on CPU 0 (kernel.ts), with this thread's stacks.
    wasm_switch_to: new WebAssembly.Suspending((prev, next, isNew, prevDead) => {
      if (exited) return never();
      const parked = prevDead ? stackDropped() : new Promise((r) => resumers.set(prev, r));
      if (isNew) {
        dropStack(resumers, next);
        queueMicrotask(() => {
          retFromFork(prev, next).then(() => trap(new Error("task returned from ret_from_fork")), trap);
        });
      } else {
        const resume = resumers.get(next);
        if (!resume) {
          trap(new Error(`switch to unknown task 0x${next.toString(16)}`));
          return never();
        }
        resumers.delete(next);
        resume(prev);
      }
      return parked;
    })
  };
  const imports = { env: { memory }, unkernel, wasi_snapshot_preview1: wasi };
  for (const imp of WebAssembly.Module.imports(module)) {
    const mod = imports[imp.module] ??= {};
    if (imp.name in mod) continue;
    const name = `${imp.module}.${imp.name}`;
    mod[imp.name] = () => {
      fatal(`the kernel called ${name}, which only CPU 0's host serves`);
      throw new Error(`${name} called on CPU ${cpu2}`);
    };
  }
  let instance;
  try {
    instance = await WebAssembly.instantiate(module, imports);
  } catch (e) {
    fatal(`instantiation failed: ${e?.message ?? e}`);
    return;
  }
  const ex = instance.exports;
  const entryName = init.resume ? "kw_secondary_resume" : "kw_secondary_entry";
  if (typeof ex[entryName] !== "function") {
    fatal(`this kernel has no ${entryName} export`);
    return;
  }
  jit.attach(ex);
  retFromFork = WebAssembly.promising(ex.ret_from_fork);
  const entry = WebAssembly.promising(ex[entryName]);
  let idle = init.idle;
  if (init.go) {
    const go = init.go;
    const alive = setInterval(() => {
    }, 1 << 30);
    while (Atomics.load(go, 0) === 0) {
      const w = Atomics.waitAsync(go, 0, 0);
      if (w.async) await w.value;
    }
    clearInterval(alive);
    idle = new BigInt64Array(go.buffer)[1];
  }
  port.post({ t: "running" });
  entry(idle).then(() => trap(new Error(`${entryName} returned`)), trap);
}

// vendor/js/web/web-cpu-entry.ts
var scope = globalThis;
scope.addEventListener("message", (e) => {
  const init = e.data;
  monitor(init.modules, init.cpu, init.jitPort, init.jitAsyncPorts ?? init.jitAsyncPort);
  const post = (msg, transfer) => scope.postMessage(msg, transfer);
  runCpu(init, { post }).catch((err) => post({ t: "fatal", msg: `CPU ${init.cpu}: ${errorText(err)}` }));
}, { once: true });
