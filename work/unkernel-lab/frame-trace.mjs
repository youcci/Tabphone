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
    'jit.install': ['cpu', 'slot', 'gen', 'batchSize', 'installed'],
    'input.coalesce': ['phase', 'inputSeq', 'replacedBy'],
    'input.dispatch': ['phase', 'inputSeq'],
    'input.guest': ['phase', 'inputSeq'],
    'jit.compile_start': ['cpu', 'slot', 'gen', 'batchSize'],
    'jit.tf_ready': ['cpu', 'slot', 'gen'],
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
  device.frameTrace = {
    write,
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
      receive.call(this, event);
      write('jit.install', cpu, first.slot, first.gen, size, (Atomics.load(installed, 0) - before) >>> 0);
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
  if (state.asyncJit) {
    state.frameTrace = frameTrace;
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
    // The compile promise has just been created. Per-key attribution
    // excludes cached jobs and includes same-batch waiters.
    rememberCompiled = (key, entry) => {
      if (active && write) for (const j of active) {
        if (j.key === key) write('jit.compile_start', j.cpuId, j.slot, j.gen, active.length);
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
