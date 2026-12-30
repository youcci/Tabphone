// SPDX-License-Identifier: AGPL-3.0-only
// One 64-byte slot per event. All writers use the page's performance.now()
// domain, so rawSwapsMs can be correlated directly with a snapshot. Only the
// reader creates event objects. No file contents, keys or JIT payloads.
function schema() {
  return {
    'input.receive': ['phase', 'sourceMs', 'inputSeq'],
    'input.write': ['phase', 'durationMs', 'inputSeq'],
    'guest.submit': ['client', 'queue', 'commandSeq', 'bytes'],
    'displayWait.add': ['slot', 'surface', 'timeoutMs', 'requested', 'actual'],
    'displayWait.complete': ['slot', 'surface', 'outcome', 'requested', 'actual'],
    'metal.command': ['client', 'commandSeq', 'encodeMs', 'uploadMs', 'commandMs', 'waitMs'],
    'gpu.submit': ['submitMs'],
    'scanout.stage': ['surface', 'path'],
    'scanout.present': ['surface'],
    'scanout.hardware': ['surface', 'swap'],
    'scanout.unstaged': ['surface'],
    'frame.receive': ['surface', 'swap', 'directGpu'],
    'jit.request': ['cpu', 'slot', 'gen', 'bytes'],
    'jit.ready': ['cpu', 'slot', 'gen', 'batchSize'],
    'jit.receive': ['cpu', 'slot', 'gen', 'batchSize'],
    'jit.install': ['cpu', 'slot', 'gen', 'batchSize', 'installed', 'durationMs'],
    'input.coalesce': ['phase', 'inputSeq', 'replacedBy'],
    'input.dispatch': ['phase', 'inputSeq'],
    'input.guest': ['phase', 'inputSeq'],
    'jit.compile_start': ['cpu', 'slot', 'gen', 'batchSize'],
    'jit.tf_ready': ['cpu', 'slot', 'gen'],
    // Append only. Existing readers and writers agree on the earlier IDs.
    'jit.emit': ['cpu', 'slot', 'gen', 'durationMs', 'bytes'],
    'jit.compile': ['cpu', 'slot', 'gen', 'durationMs', 'batchSize'],
    'jit.firstExec': ['cpu', 'slot', 'gen', 'sinceInstallMs'],
    'reenter.doorbell': ['durationMs'],
    'reenter.park': ['durationMs'],
    'swap.wait': ['durationMs', 'slot', 'surface', 'signaled'],
    'pointer.reversal': [],
  };
}

export function createFrameTrace(capacity = 131072) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw Error('Invalid frame trace capacity');
  const kinds = Object.fromEntries(Object.keys(schema()).map((key, i) => [key, i]));
  return {buffer: new SharedArrayBuffer(64 * (capacity + 1)), timeOrigin: performance.timeOrigin, kinds};
}

// Keep this writer and observeJitPorts self-contained. The diagnostic runner
// also registers them as a listener on the secondary CPU worker entry.
export function frameWriter({buffer, timeOrigin, kinds}) {
  const words = new Uint32Array(buffer), values = new Float64Array(buffer), wide = new BigUint64Array(buffer);
  const capacity = buffer.byteLength / 64 - 1;
  const offset = performance.timeOrigin - timeOrigin;
  const pending = [];
  let current;
  function write(kind, a=0, b=0, c=0, d=0, e=0, f=0) {
    if (kinds[kind] === undefined) throw Error('Unknown frame trace event ' + kind);
    if (kind === 'input.receive' && a >= 0 && a <= 3) {
      c = Atomics.add(words, 1, 1) + 1;
      // The panel may thin a move burst while a write is in flight. Keep a
      // bounded, local match queue. Never put coordinates in the trace.
      if (pending.length === 256) pending.shift();
      pending.push({phase:a, inputSeq:c, point:current});
      current = undefined;
    }
    const seq = Atomics.add(words, 0, 1) + 1;
    const i = 8 * (1 + (seq - 1) % capacity);
    Atomics.store(words, 2*i, 0);
    words[2*i+1] = kinds[kind];
    values[i+1] = offset + performance.now();
    values[i+2] = a;
    values[i+3] = b;
    values[i+4] = c;
    // The guest event counters are uint64_t, including values above 2^53.
    if (typeof d === 'bigint') {
      wide[i+5] = d;
      wide[i+6] = e;
    } else {
      values[i+5] = d;
      values[i+6] = e;
    }
    values[i+7] = f;
    Atomics.store(words, 2*i, seq);
    return kind === 'input.receive' ? c : seq;
  };
  write.capture = ({phase, x, y}) => {
    current = phase >= 0 && Number.isFinite(x) && Number.isFinite(y)
      ? [Math.fround(x), Math.fround(y)] : undefined;
  };
  write.dispatch = (phase, x, y) => {
    const at = pending.findIndex(e => e.phase === phase &&
      (!e.point || (e.point[0] === x && e.point[1] === y)));
    if (at < 0) return 0; // e.g. an internally generated toolbar swipe
    const inputSeq = pending[at].inputSeq;
    for (const e of pending.splice(0, at + 1)) {
      if (e.phase === 1 && e.inputSeq !== inputSeq) write('input.coalesce', 1, e.inputSeq, inputSeq);
    }
    write('input.dispatch', phase, inputSeq);
    return inputSeq;
  };
  return write;
}

export function frameSnapshot({buffer, timeOrigin}) {
  const words = new Uint32Array(buffer), values = new Float64Array(buffer), wide = new BigUint64Array(buffer);
  const capacity = buffer.byteLength / 64 - 1;
  const total = Atomics.load(words, 0), events = [], fields = schema(), names = Object.keys(fields);
  const exact = n => n <= Number.MAX_SAFE_INTEGER ? Number(n) : n.toString();
  for (let seq = Math.max(1, total - capacity + 1); seq <= total; seq++) {
    const i = 8 * (1 + (seq - 1) % capacity);
    if (Atomics.load(words, 2*i) !== seq) continue;
    const kind = names[words[2*i+1]];
    const event = {seq, atMs: values[i+1], kind};
    for (let j = 0; j < fields[kind].length; j++) {
      const field = fields[kind][j];
      event[field] = field === 'requested' || field === 'actual' ? exact(wide[i+2+j]) : values[i+2+j];
    }
    if (kind === 'swap.wait') event.longWait = event.durationMs >= 33;
    if (kind === 'displayWait.complete') event.outcome = event.outcome ? 'signal' : 'timeout';
    if (kind === 'scanout.stage') event.path = ['cpu', 'async', 'gpu'][event.path];
    // Skip records overwritten or still being published during the read.
    if (Atomics.load(words, 2*i) === seq) events.push(event);
  }
  events.sort((a,b) => a.atMs - b.atMs || a.seq - b.seq);
  // Temporal watermarks, not proof that the app rendered that input. A
  // frame in flight when the next input arrives retains its submit ID.
  let delivered = 0, submitted = 0;
  const swaps = new Map();
  for (const event of events) {
    if (event.kind === 'input.guest') delivered = event.inputSeq;
    if (event.kind === 'guest.submit') event.inputSeq = submitted = delivered;
    if (event.kind === 'gpu.submit' || event.kind === 'scanout.present' || event.kind === 'scanout.hardware')
      event.inputSeq = submitted;
    if (event.kind === 'scanout.hardware') swaps.set(event.swap, submitted);
  }
  for (const event of events) if (event.kind === 'frame.receive') event.inputSeq = swaps.get(event.swap) ?? 0;
  return {timeOrigin, capacity, total, dropped: total - events.length, events};
}

// Observe only the panel connection passed to session.connect. Do not wrap
// other VM sockets, change the stream, or retain any packet data.
export function tracedPanel(vm, write) {
  // Capture before the existing worker onmessage handler invokes input.receive.
  // A restored session gets another connection on the same worker.
  if (write.capture && !write.listening && typeof self !== 'undefined') {
    self.addEventListener('message', ({data}) => {
      if (data?.type === 'input') write.capture(data);
    }, {capture:true});
    write.listening = true;
  }
  async function connect(port) {
    const {readable, writable} = await vm.connect(port);
    const writer = writable.getWriter();
    async function send(bytes) {
      // IDTM adds a 20-byte timestamp before the IDTC touch packet.
      const offset = bytes.length - 20;
      if (bytes[offset+2] === 0x4e) return writer.write(bytes); // IDNP panel setup
      const phase = bytes[offset+2] === 0x54 ? bytes[offset+8] : -1;
      const view = phase >= 0 && new DataView(bytes.buffer, bytes.byteOffset + offset, 20);
      const inputSeq = view && write.dispatch?.(phase, view.getFloat32(12,true), view.getFloat32(16,true));
      const start = performance.now();
      await writer.write(bytes);
      write('input.write', phase, performance.now() - start, inputSeq || 0);
      // Last observable guest boundary: accepted by vsock, no HID ack on IDTC.
      if (inputSeq) write('input.guest', phase, inputSeq);
    }
    return {readable, writable: {getWriter: () => ({write: send})}};
  }
  return {connect};
}

// Command encode/upload counters are updated together on successful submits,
// including the pipelined fast path. GPUQueue.submit time excludes fence waits.
export function traceMetal(device, write) {
  const queue = device.gpu.queue, submit = queue.submit;
  queue.submit = function(commands) {
    const start = performance.now();
    const result = submit.call(this, commands);
    write('gpu.submit', performance.now() - start);
    return result;
  };
  const p = device.profile;
  let submissions = p.submissions, encode = p.encodeMs, upload = p.uploadMs;
  let command = p.commandMs, wait = p.waitMs;
  const waits = new Map();
  device.frameTrace = {
    write(kind, ...args) {
      const seq = write(kind, ...args);
      const [slot, surface, signaled] = args;
      if (kind === 'displayWait.add') waits.set(slot, performance.now());
      if (kind === 'displayWait.complete' && waits.has(slot)) {
        const duration = performance.now() - waits.get(slot);
        waits.delete(slot);
        write('swap.wait', duration, slot, surface, signaled);
      }
      return seq;
    },
    command(client, seq) {
      if (submissions === p.submissions) return;
      write('metal.command', client, seq, p.encodeMs - encode, p.uploadMs - upload, p.commandMs - command, p.waitMs - wait);
      submissions = p.submissions;
      encode = p.encodeMs;
      upload = p.uploadMs;
      command = p.commandMs;
      wait = p.waitMs;
    },
  };
}

// A port delivers a single compiled module or a super-module. Measure the
// actual install count around the synchronous handler. Stale generations and
// failed installs must not count as successes. Batch IDs use the first slot.
export function observeJitPorts(ports, cpu, state, write) {
  // modules.mjs exposes 20 uint32 counters per CPU, asyncInstalled at +14.
  const installed = new Uint32Array(state.buffer, 4 * (cpu * 20 + 14), 1);
  for (const port of ports) {
    const send = port.postMessage, receive = port.onmessage;
    port.postMessage = function(data, transfer) {
      if (data?.t === 'compile') write('jit.request', cpu, data.slot, data.gen, data.bytes.length);
      return send.call(this, data, transfer);
    };
    port.onmessage = function(event) {
      const data = event.data;
      if (data?.t !== 'compiled' && data?.t !== 'compiled-super') return receive.call(this, event);
      const first = data.items ? data.items[0] : data;
      const size = data.items ? data.items.length : 1;
      const before = Atomics.load(installed, 0);
      write('jit.receive', cpu, first.slot, first.gen, size);
      const start = performance.now();
      receive.call(this, event);
      write('jit.install', cpu, first.slot, first.gen, size, (Atomics.load(installed, 0) - before) >>> 0,
        performance.now() - start);
    };
  }
}

// beginModules creates only CPU 0's dedicated compiler channels, synchronously.
// Keep the original constructor for every other channel and every other task.
export function traceMainJit(setup, opts, getState, frameTrace, write) {
  const Channel = globalThis.MessageChannel, ports = [];
  try {
    globalThis.MessageChannel = class extends Channel {
      constructor() { super(); ports.push(this.port2); }
    };
    setup(...opts);
  } finally {
    globalThis.MessageChannel = Channel;
  }
  const state = getState();
  if (state) state.frameTrace = frameTrace;
  if (state?.asyncJit) {
    for (const port of ports) port.postMessage({t: 'frame-trace', frameTrace});
    observeJitPorts(ports, 0, state, write);
  }
}

// Only traced origins serve these listeners, after the entry's own handler
// has attached its JIT ports. The original worker sources stay unchanged.
export function secondaryTraceListener() {
  return `
self.addEventListener('message', ({data}) => {
  const {modules, cpu, jitAsyncPorts} = data;
  if (modules?.frameTrace && jitAsyncPorts)
    (${observeJitPorts})(jitAsyncPorts, cpu, modules, (${frameWriter})(modules.frameTrace));
}, {once:true});`;
}

// Timestamp readiness at the compiler, before the vCPU can block in Wasm.
// CPU 0's first message on each shard carries the shared trace descriptor.
export function compilerTraceListener() {
  return `
{
  let write;
  // These names belong to the unminified compiler bundle. Instrument only
  // traced origins. A cache hit, a queued request and a ready module do
  // not in themselves indicate compilation or TurboFan promotion.
  const warm = new WeakMap(), destinations = new WeakMap();
  if (typeof startCompileJob === 'function' && typeof startSuperBatch === 'function' &&
      typeof rememberCompiled === 'function') {
    let active;
    const solo = startCompileJob, batch = startSuperBatch, remember = rememberCompiled;
    function during(jobs, fn, args) {
      const previous = active;
      active = jobs;
      try { return fn(...args); } finally { active = previous; }
    }
    startCompileJob = (...args) => during([args[0]], solo, args);
    startSuperBatch = (...args) => during(args[0], batch, args);
    if (typeof toWasm === 'function' && typeof isRegion === 'function') {
      const emit = toWasm;
      toWasm = bytes => {
        if (!write || !active || !isRegion(bytes)) return emit(bytes);
        const j = active.find(job => job.bytes === bytes || job.bytes === bytes.buffer);
        const start = performance.now();
        const raw = emit(bytes);
        if (j) write('jit.emit', j.cpuId, j.slot, j.gen, performance.now() - start, raw.length);
        return raw;
      };
    }
    const compiling = new WeakSet();
    // The compile promise has just been created. Per-key attribution
    // excludes cached jobs and includes same-batch waiters.
    rememberCompiled = (key, entry) => {
      if (active && write) for (const j of active) {
        if (j.key === key) write('jit.compile_start', j.cpuId, j.slot, j.gen, active.length);
      }
      // A super-module has one V8 promise, even with many regions and
      // waiters. Measure to fulfillment, before prewarming or delivery.
      if (active && write && entry.promise && !compiling.has(entry.promise)) {
        const j = active.find(job => job.key === key);
        if (j) {
          compiling.add(entry.promise);
          const start = performance.now(), size = active.length;
          entry.promise.then(() => write('jit.compile', j.cpuId, j.slot, j.gen,
            performance.now() - start, size), () => {});
        }
      }
      return remember(key, entry);
    };
  }
  if (typeof prewarmModuleOffThread === 'function' && typeof tierUp === 'function' &&
      typeof count === 'function') {
    const prewarm = prewarmModuleOffThread, promote = tierUp, increment = count;
    let promoting;
    prewarmModuleOffThread = (module, names) => {
      const instance = prewarm(module, names);
      if (instance) warm.set(module, instance.exports);
      return instance;
    };
    // Only the compiler's positive tier detection counts. Exhausting the
    // pacing budget or finishing a Liftoff warm call is insufficient.
    tierUp = async fn => {
      promoting = fn;
      try { return await promote(fn); } finally { promoting = undefined; }
    };
    count = (name, ...args) => {
      if (write && name === 'turbofanPretiered') {
        for (const [cpu,slot,gen] of destinations.get(promoting) ?? [])
          write('jit.tf_ready', cpu, slot, gen);
      }
      return increment(name, ...args);
    };
  }
  self.addEventListener('message', ({data}) => {
    const {port, cpu=0} = data;
    if (!port || (data.t !== 'init' && data.t !== 'attach')) return;
    if (data.t === 'init') port.addEventListener('message', ({data}) => {
      if (data?.t === 'frame-trace') write = (${frameWriter})(data.frameTrace);
    }, {once:true});
    const send = port.postMessage;
    port.postMessage = function(reply, transfer) {
      if (write && (reply.t === 'compiled' || reply.t === 'compiled-super')) {
        const first = reply.items ? reply.items[0] : reply;
        const functions = warm.get(reply.module);
        for (const item of reply.items ?? [reply]) {
          if (item.tfReady === true) write('jit.tf_ready', cpu, item.slot, item.gen);
          const fn = functions?.[item.exportName ?? 'f'];
          if (fn && !item.cached) {
            if (!destinations.has(fn)) destinations.set(fn, []);
            destinations.get(fn).push([cpu, item.slot, item.gen]);
          }
        }
        write('jit.ready', cpu, first.slot, first.gen, reply.items ? reply.items.length : 1);
      }
      return send.call(this, reply, transfer);
    };
  });
}`;
}

function jitTotals() {
  return {jitRequests:0, jitEmits:0, jitCompiles:0, jitInstalls:0, jitFirstExecs:0,
    jitEmitMs:0, jitCompileMs:0, jitInstallMs:0};
}

function countJit(totals, event) {
  const ms = event.durationMs || 0;
  switch (event.kind) {
    case 'jit.request': totals.jitRequests++; break;
    case 'jit.emit': totals.jitEmits++; totals.jitEmitMs += ms; break;
    case 'jit.compile': totals.jitCompiles++; totals.jitCompileMs += ms; break;
    case 'jit.install': totals.jitInstalls += event.installed ?? 1; totals.jitInstallMs += ms; break;
    case 'jit.firstExec': totals.jitFirstExecs++; break;
  }
}

// Cumulative totals strictly before each boundary. Adjacent phase
// differences use exactly the same half-open intervals as gap attribution.
export function jitSnapshots(events, boundaries) {
  const totals = jitTotals(), snapshots = new Map();
  const ordered = events.filter(e => e.kind.startsWith('jit.') && Number.isFinite(e.atMs))
    .sort((a,b) => a.atMs - b.atMs);
  let i = 0;
  for (const ms of boundaries.filter(Number.isFinite).sort((a,b) => a-b)) {
    while (i<ordered.length && ordered[i].atMs<ms) countJit(totals,ordered[i++]);
    snapshots.set(ms,{...totals});
  }
  return snapshots;
}

// DOM swaps and trace events share one page clock. Include the two partial
// intervals at window boundaries, even when the screen never updated.
// Point events use [start,end). A wait is timestamped at completion and
// contributes only the part of its duration that intersects this gap.
export function summarizeGaps(swapsMs, events = [], {
  minGapMs = 33, windowStartMs, windowEndMs, reversalsMs, originsMs = [],
} = {}) {
  if (!Number.isFinite(minGapMs) || minGapMs <= 0) throw RangeError('Invalid gap threshold');
  const times = swapsMs.filter(Number.isFinite).sort((a,b) => a-b);
  const start = windowStartMs ?? times[0], end = windowEndMs ?? times.at(-1);
  if (start == null || end == null) return [];
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) throw RangeError('Invalid gap window');
  const turns = reversalsMs ?? events.filter(e => e.kind === 'pointer.reversal').map(e => e.atMs);
  const gaps = [];
  let startMs = start;
  for (const endMs of [...times.filter(t => t > start && t < end), end]) {
    const durationMs = endMs - startMs;
    const epsilon = Number.EPSILON * Math.max(Math.abs(startMs), Math.abs(endMs));
    if (durationMs > 0 && durationMs + epsilon >= minGapMs) {
      const nearest = points => points.reduce((d,t) =>
        d == null || Math.abs(startMs-t) < Math.abs(d) ? startMs-t : d, null);
      const msFromReversal = nearest(turns);
      gaps.push({startMs, endMs, durationMs, msFromReversal, msFromOrigin:nearest(originsMs),
        nearestReversalMs:msFromReversal == null ? null : Math.abs(msFromReversal),
        inputWrites:0, guestSubmits:0, gpuSubmits:0, stagedImages:0, presents:0, hardwarePresents:0,
        unstagedPresents:0, swapWaits:0, swapWaitMs:0, longSwapWaits:0,
        ...jitTotals(), reenterDoorbells:0, reenterParks:0});
    }
    startMs = endMs;
  }
  // Binary search also handles unsorted snapshots and waits spanning
  // several swaps without scanning the entire trace for each gap.
  for (const e of events) {
    if (!Number.isFinite(e.atMs)) continue;
    const wait = e.kind === 'swap.wait';
    const ms = e.durationMs || 0;
    const at = wait ? e.atMs - ms : e.atMs;
    let lo = 0, hi = gaps.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (gaps[mid].endMs <= at) lo = mid + 1;
      else hi = mid;
    }
    if (wait && ms > 0) {
      for (let i=lo; i<gaps.length && gaps[i].startMs < e.atMs; i++) {
        const g = gaps[i];
        g.swapWaits++;
        g.swapWaitMs += Math.min(g.endMs,e.atMs) - Math.max(g.startMs,at);
        if (ms >= 33) g.longSwapWaits++;
      }
      continue;
    }
    const g = gaps[lo];
    if (!g || at < g.startMs) continue;
    switch (e.kind) {
      case 'input.write': g.inputWrites++; break;
      case 'guest.submit': g.guestSubmits++; break;
      case 'gpu.submit': g.gpuSubmits++; break;
      case 'scanout.stage': g.stagedImages++; break;
      case 'scanout.present': g.presents++; break;
      case 'scanout.hardware': g.hardwarePresents++; break;
      case 'scanout.unstaged': g.unstagedPresents++; break;
      case 'swap.wait': g.swapWaits++; break;
      case 'reenter.doorbell': g.reenterDoorbells++; break;
      case 'reenter.park': g.reenterParks++; break;
      default: countJit(g,e);
    }
  }
  return gaps;
}

// Only the v30 diagnostic bundle calls this at a successful JitHost
// table.set. The temporary Wasm thunk has the same (4 x i64) -> i64 type.
// cpu=0 is a warm/install probe. On the first real call, restore the original
// function before tail-calling it, including for chains that return here.
export function firstExecution(table, index, fn, cpu, gen, write) {
  if (!write) return fn;
  firstExecution.module ??= new WebAssembly.Module(Uint8Array.of(
    0,97,115,109,1,0,0,0,
    1,12,2, 96,0,0, 96,4,126,126,126,126,1,126,
    2,11,2, 0,1,116,0,0, 0,1,102,0,1, // imports t (trace) and f (target)
    3,2,1,1, 7,5,1,1,102,0,2,
    10,23,1,21,0,
    32,1,80,4,64,5,16,0,11, // unless i64.eqz(cpu), call t
    32,0,32,1,32,2,32,3,18,1,11, // return_call f
  ));
  const installed = performance.now();
  function trace() {
    if (table.get(index) !== thunk) return;
    table.set(index, fn);
    write('jit.firstExec', cpu, Number(index), gen, performance.now() - installed);
  }
  const thunk = new WebAssembly.Instance(firstExecution.module, {'':{t:trace, f:fn}}).exports.f;
  return thunk;
}
