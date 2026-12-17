// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dispatchReader,dispatchCapacity,dispatchMagic} from './schedule.mjs';
import {decodeSchedule,scheduleWindow,homePlacement} from './report-schedule.mjs';

function ring(){
  const b=new SharedArrayBuffer((4+dispatchCapacity*8)*4);
  const w=new Uint32Array(b);
  w.set([dispatchMagic,dispatchCapacity,8,0]);
  return {b,w,read:dispatchReader(b,0)};
}
const task=(ms,state,detail=0,cpu=0,alias=1,count=0)=>[Math.round(ms*1e6),1|(state<<4)|(detail<<8)|(cpu<<16),alias,count];
const row=(...events)=>({epoch:1000,at:1100,first:0,events,unpublished:0});
const decode=(...events)=>decodeSchedule([row(...events)],2);

test('scheduler reader waits for publication and replaces task IDs',()=>{
  const {w,read}=ring();
  w.set([0,17,20000,2,41523,0,123,2,2,33,21000,2,41523,0,567,2],4);
  Atomics.store(w,3,2);
  assert.deepEqual(read(),{first:0,events:[],unpublished:2});
  Atomics.store(w,4,1);
  const base=2*4294967296;
  assert.deepEqual(read(),{first:0,events:[[base+20000,17,1,base+123],[base+21000,33,1,base+567]],unpublished:0});
  w.set([3,18,22000,2,8153,0,123,0],20);Atomics.store(w,3,3);
  assert.deepEqual(read().events,[[base+22000,18,2,123]]);
  w[3]+=dispatchCapacity+1;
  assert.throws(read,/overrun/);
});
test('scheduler rejects incomplete batches, bad clocks and unknown tags',()=>{
  const {b,w}=ring();
  w[2]=7;assert.throws(()=>dispatchReader(b,0),/layout/);
  assert.throws(()=>dispatchReader(new ArrayBuffer(16),0),/memory/);
  assert.throws(()=>decodeSchedule([row(task(2,1)),row(task(3,3,1))],2),/Incomplete/);
  assert.throws(()=>decode(task(2,1),task(0.1,2)),/clock reversed/);
  for(const sample of [task(1,1,1),task(1,6),task(1,3,0),task(1,5,8),task(1,1,0,2)])
    assert.throws(()=>decode(sample),/Invalid scheduling event/);
});
test('sleep, wake and preemption intervals partition a clipped gesture window',()=>{
  const s=decode(task(1,1),task(2,5,6),task(3,4),task(8,3,1),
    task(18,5,7,1),task(20,4,0,1),task(23,1,0,1),task(36,2,0,1),task(42,1),task(55,3,4));
  const w=scheduleWindow(s,[[1002,1030],[1035,1048]]);
  assert.deepEqual(w.home,{running:20,ready:9,sleep:12,unknown:0,slices:4,longestReady:6,
    completeScheduledMs:0,retired:0,scheduledMips:null,excludedEdgeInstructions:0,
    longestSleep:12,waits:{futex:12},wakers:{sameProcess:12},wakePending:2});
  assert.equal(w.durationMs,41);
  const partial=scheduleWindow(s,[[1010,1015]]).home;
  assert.equal(partial.wakePending,0);assert.equal(partial.sleep,5);
  assert.throws(()=>scheduleWindow(s,[[1010,1020],[1012,1030]]),/Invalid/);
  assert.throws(()=>scheduleWindow(s,[[1020,1101]]),/Invalid/);
});
test('clock jitter is disclosed and unobserved wakeups stay unknown',()=>{
  const s=decode(task(10,3,4),task(20,4),task(19.995,1),task(28,3,1),task(38,1),task(50,2));
  assert.equal(s.quality.invalidIntervals,1);
  assert.equal(s.quality.reversedTimestamps,1);
  assert.equal(s.quality.totalCorrectionMs,0.005);
  const w=scheduleWindow(s,[[1005,1050]]);
  assert.equal(w.home.unknown,15);
  assert.equal(w.home.wakers.unobserved,10);
  assert.equal(w.home.ready,0);
  assert.equal(w.home.running,20);
});
test('separate simultaneous leaders cannot be merged',()=>{
  const s=decode(task(10,1),task(15,1,0,1,2),task(23,2),task(26,2,0,1,2));
  assert.throws(()=>scheduleWindow(s,[[1005,1030]]),/Overlapping/);
});
test('only complete slices count across CPU migration and counter low-word overflow',()=>{
  const from=4294967290;
  const s=decode(task(1,1,0,0,1,from),task(9,2,0,0,1,from+80000),
    task(11,1,0,1,1,100),task(16,2,0,1,1,50100),task(19,1,0,0,1,from+120000),
    task(30,3,4,0,1,from+270000));
  const a=scheduleWindow(s,[[1001,1020]]).home;
  assert.equal(a.retired,130000);
  assert.equal(a.completeScheduledMs,13);
  assert.equal(a.scheduledMips,10);
  assert.equal(a.excludedEdgeInstructions,150000);
  const b=scheduleWindow(s,[[1002,1004],[1006,1008]]).home;
  assert.equal(b.retired,0);assert.equal(b.excludedEdgeInstructions,80000);
  assert.throws(()=>decode(task(1,1,0,0,1,100),task(2,2)),/counter reversed/);
  assert.throws(()=>decode(task(1,1,0,0,1,2**53)),/Invalid/);
  assert.throws(()=>decode(task(1,1).slice(0,3)),/Invalid/);
});
test('coincident timestamps preserve counts once on the window boundary',()=>{
  const s=decode(task(1,1),task(3,2,0,0,1,90),task(3,1,0,0,1,100),task(3,2,0,0,1,108),
    task(4,1,0,0,1,120),task(6,2,0,0,1,180));
  const w=scheduleWindow(s,[[1001,1003],[1003,1006]]).home;
  assert.equal(w.retired,158);
  assert.equal(w.completeScheduledMs,4);
});
test('placement clips both edges and never counts a switch across separate gestures',()=>{
  const s=decode(task(1,1),task(8,2),task(9,1,0,1),task(14,2,0,1),task(16,1),task(23,2));
  const p=homePlacement(s,[[1003,1013],[1016,1018]]);
  assert.deepEqual(p.cpuMs,[7,4]);
  assert.equal(p.cpusUsed,2);
  assert.equal(p.segments,3);
  assert.equal(p.switches,1);
  assert.equal(p.readyMs,1);
  assert.equal(p.largestSharePercent,63.636);
  assert.deepEqual(homePlacement(s,[[1002,1004],[1017,1022]],0).cpuMs,[7,0]);
  assert.throws(()=>homePlacement(s,[[1002,1022]],0),/outside requested affinity/);
  assert.throws(()=>homePlacement(s,[[1001,1020]],2),/Invalid placement/);
  assert.throws(()=>homePlacement(s,[[1001,1035]]),/Incomplete scheduling/);
});
test('the placement of a wakeup event is not the CPU that ran the thread',()=>{
  const s=decode(task(1,1),task(4,3,1),task(6,5,0,1),task(8,4,0,1),task(11,1),task(20,2));
  const p=homePlacement(s,[[1002,1020]],0);
  assert.deepEqual(p.cpuMs,[11,0]);
  assert.equal(p.sleepMs,4);
  assert.equal(p.readyMs,3);
  assert.equal(p.switches,0);
});
