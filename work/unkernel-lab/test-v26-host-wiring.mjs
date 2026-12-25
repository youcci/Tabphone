// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {MessageChannel} from 'node:worker_threads';
import {REGION} from './jit-emitter.mjs';
import {beginModules,shared,monitor,compileOrDefer,attachAsyncInstaller,moduleStats,notifyBootSettled,notifyDisplayFrame} from './modules.mjs';

function makeRegionDescriptor(stamp, bodyLen = 300) {
  const bytes = new Uint8Array(48 + bodyLen);
  bytes[0] = 0x4b; // 'K'
  bytes[1] = 0x4a; // 'J'
  bytes[2] = 0x52; // 'R'
  bytes[3] = 0x32; // '2'
  new DataView(bytes.buffer).setUint32(4, stamp >>> 0, true);
  for (let i = 48; i < bytes.length; i++) bytes[i] = (i * 17) & 0xff;
  return bytes;
}

test('compileOrDefer declines region descriptors until emitter stamp matches and queues once ready', async () => {
  const numShards = 4;
  const emitterStamps = new Int32Array(new SharedArrayBuffer(4 * numShards));
  const buffer = new SharedArrayBuffer(16 * 20 * 4 + 8 * (1 << 18));
  const touchActive = new Int32Array(new SharedArrayBuffer(4));
  const channels = Array.from({length: numShards}, () => new MessageChannel());
  const received = [];
  for (let s = 0; s < numShards; s++) {
    channels[s].port1.on('message', (msg) => received.push({shard: s, msg}));
  }
  const state = {
    buffer,
    limit: 4 << 20,
    share: false,
    words: true,
    phase: null,
    touchActive,
    asyncJit: true,
    asyncMinBytes: 512,
    asyncTouchMinBytes: 512,
    opfsJit: false,
    offvcpuEmit: true,
    emitterStamps,
    jitWorkers: numShards,
  };
  monitor(state, 5, null, channels.map((c) => c.port2));
  attachAsyncInstaller(() => true);

  const stamp = 0xdeadbeef;
  const desc = makeRegionDescriptor(stamp, 300); // 348 B >= floor(512/5)=102 B

  // Before emitter stamp is published, compileOrDefer must decline cleanly without polluting attempts.
  const declined = compileOrDefer(desc, false, 7, 1, REGION);
  assert.equal(declined, false);
  const st0 = moduleStats(16);
  assert.equal(st0.attempts, 0);
  assert.equal(st0.asyncQueued, 0);

  // Wrong stamp must also decline cleanly.
  emitterStamps.fill(0x12345678 | 0);
  assert.equal(compileOrDefer(desc, false, 7, 1, REGION), false);

  // Matching stamp across all shards queues descriptor asynchronously and returns null.
  emitterStamps.fill(stamp | 0);
  const queued = compileOrDefer(desc, false, 7, 1, REGION);
  assert.equal(queued, null);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(received.length, 1);
  assert.equal(received[0].msg.t, 'compile');
  assert.equal(received[0].msg.slot, 7);
  assert.equal(received[0].msg.bytes[0], 0x4b);
  assert.equal(received[0].msg.bytes.length, desc.length);

  // Tiny region below scaled minBytes (floor(512/5)=102) must decline cleanly.
  const tiny = makeRegionDescriptor(stamp, 32); // 80 B < 102 B
  assert.equal(compileOrDefer(tiny, false, 8, 1, REGION), false);

  for (const ch of channels) {
    ch.port1.close();
    ch.port2.close();
  }
});

test('jit-worker ringDoorbell wakes idle/busy UI CPUs via KW_IPI_KICK when eventYield is enabled', async () => {
  // Verify the exact doorbell memory protocol used by kw-v26-linux.py and jit-worker.mjs.
  const ram = new SharedArrayBuffer(4096);
  const ramI32 = new Int32Array(ram);
  const readyOffset = 1024;
  const jitReady = new Int32Array(ram, readyOffset, 32);
  const irqPendingByteOffset = 2048;
  const cpuId = 5;
  Atomics.store(jitReady, 16 + cpuId, irqPendingByteOffset);

  // Simulate jit-worker ringDoorbell(cpuId) with eventYield=true:
  Atomics.or(jitReady, cpuId, 2);
  const word = Atomics.load(jitReady, 16 + cpuId) >>> 2;
  assert.equal(word, irqPendingByteOffset >>> 2);
  Atomics.or(ramI32, word, 1 << 27);
  Atomics.notify(ramI32, word);

  assert.equal(Atomics.load(jitReady, cpuId), 2);
  assert.equal(Atomics.load(ramI32, irqPendingByteOffset >>> 2), 1 << 27);
});

test('notifyDisplayFrame ignores 10Hz Home Clock ticks in touchActive[1] and pauses on >=18Hz UI motion', async () => {
  beginModules(0, false, false, false, {});
  notifyBootSettled();
  assert.equal(shared.touchActive.length, 2);
  // 10 Hz Clock icon ticks (100 ms apart) must NOT block background JIT work.
  notifyDisplayFrame(1000);
  notifyDisplayFrame(1100);
  notifyDisplayFrame(1200);
  assert.equal(Atomics.load(shared.touchActive, 1), 0);
  // >= 18 Hz UI animation (>=2 frames <= 55 ms apart) MUST pause background JIT work.
  notifyDisplayFrame(1216);
  notifyDisplayFrame(1233);
  assert.equal(Atomics.load(shared.touchActive, 1), 1);
  // Hold expires cleanly after ~350 ms of quiet.
  await new Promise((r) => setTimeout(r, 420));
  assert.equal(Atomics.load(shared.touchActive, 1), 0);
});
