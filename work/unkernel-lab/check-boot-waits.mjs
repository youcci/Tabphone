// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bootTrace,launchStage} from './report-boot-waits.mjs';

test('Launch records distinguish the parent, live child, proxy and target image',()=>{
  assert.deepEqual([0,3,19,51,115,243,499,1011,2035,2041,1076,4083,8195].map(launchStage),
    ['unobserved','request','fork','child','loading','loaded','proxy','replace','image','image','image','exit','failed']);
  for(const bad of [65536,-1,null,0.5])assert.throws(()=>launchStage(bad));
});

test('Capture only known service names and numeric data from completed rounds',()=>{
  const sample=`BOOTEXEC 5920 SpringBoard
BOOTEXEC 6098 privateName
BOOTJOB 2 runningboardd 115
BOOTSTEP 2 115 14
BOOTPROXY 2 41 1 0 0 0
BOOTWAIT 2 SpringBoard L kevent_id 0 other 1 1
BOOTWAIT 2 backboardd L kevent_id 0 other 1 0
BOOTWAIT 2 privateName W private_function 0 other 1 1
BOOTROUND 2 13140 62 0\r
BOOTJOB 3 backboardd 2041`;
  const trace=bootTrace(sample+'\n'+sample);
  assert.deepEqual(trace.execMs,{SpringBoard:5920});
  assert.equal(trace.rounds.length,1);
  const [r]=trace.rounds;
  assert.equal(r.seq,2);
  assert.deepEqual(r.pending,[{bits:115,step:14,stage:'loading'}]);
  assert.deepEqual(r.proxies,{total:41,incomplete:1});
  assert.deepEqual(r.jobs,{runningboardd:[{bits:115,stage:'loading'}]});
  assert.deepEqual(r.unchangedKevent,['SpringBoard']);
  assert.ok(!JSON.stringify(trace).includes('private'));
});
