// SPDX-License-Identifier: AGPL-3.0-only
// One 64-byte slot per event. All writers use the page's performance.now()
// domain, so rawSwapsMs can be correlated directly with a snapshot. Only the
// reader creates event objects. No file contents, keys or JIT payloads.
function schema() {
  return {
    'input.receive': ['phase', 'sourceMs'],
    'input.write': ['phase', 'durationMs'],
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
  return function write(kind, a=0, b=0, c=0, d=0, e=0, f=0) {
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
  };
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
  return {timeOrigin, capacity, total, dropped: total - events.length, events};
}

// Observe only the panel connection passed to session.connect. Do not wrap
// other VM sockets, change the stream, or retain any packet data.
export function tracedPanel(vm, write) {
  async function connect(port) {
    const {readable, writable} = await vm.connect(port);
    const writer = writable.getWriter();
    async function send(bytes) {
      // IDTM adds a 20-byte timestamp before the IDTC touch packet.
      const offset = bytes.length - 20;
      if (bytes[offset+2] === 0x4e) return writer.write(bytes); // IDNP panel setup
      const phase = bytes[offset+2] === 0x54 ? bytes[offset+8] : -1;
      const start = performance.now();
      await writer.write(bytes);
      write('input.write', phase, performance.now() - start);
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
        write('jit.ready', cpu, first.slot, first.gen, reply.items ? reply.items.length : 1);
      }
      return send.call(this, reply, transfer);
    };
  });
}`;
}
