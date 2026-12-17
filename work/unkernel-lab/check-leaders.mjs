// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trackLeaders} from './leaders.mjs';
import {summarize} from './report-leaders.mjs';

const index={'.01':[[512,8192,'UIKit']],'.02':[[24,8192,'ObjC runtime']]};
const cache='/test/dyld_shared_cache_arm64e';
test('shared offsets are scoped to their cache file, process and CPU',()=>{
  const {observe,take}=trackLeaders();
  function record(pid,cpu,kind='decoded',suffix='.01'){
    observe(index,cache+suffix,6301n,kind,'SpringBoard',pid,pid,cpu);
  }
  record(15791,3,'compiled');
  take();
  record(512,1);
  record(512,1);
  record(512,1,'compiled');
  record(512,2);
  record(512,1);
  record(512,1,'decoded','.02');
  observe(index,'/unrecognized',6301n,'decoded','SpringBoard',502,512,1);
  const counts=take();
  assert.deepEqual(counts['home main'].UIKit,{samples:5,compiled:1,decoded:4,untracked:0,
    first:0,same:0,foreignOnly:1,shared:3,previousJit:4,foreignJitOnly:2,localJit:1,evicted:0});
  assert.equal(counts['home main']['ObjC runtime'].first,1);
  assert.equal(counts['home workers'].other.untracked,1);
  assert.doesNotMatch(JSON.stringify(counts),/15791|6301|unrecognized|dyld_shared/);
  assert.equal(Object.keys(take()).length,0);
});
test('history remains bounded and interval reports reconcile the original samples',()=>{
  const {observe,take}=trackLeaders(1);
  for(const off of [700n,700n,999n,700n])observe(index,cache+'.01',off,'decoded','SpringBoard',3,3,7);
  observe(index,cache+'.01',700n,'decoded','another task',3,3,1);
  const rows=[{started:4,at:9,leaders:take(),counts:{SpringBoard:{decoded:4,kernel:1},other:{decoded:1}},
    components:{UIKit:{total:5}}}];
  const res=summarize(rows,[[4,9]]);
  assert.equal(res.all.evicted,2);
  assert.equal(res.all.same,2);
  assert.equal(res.all.first,3);
  assert.equal(res.homeMain[0].samples,4);
  assert.equal(res.coveredMs,5);
  assert.throws(()=>summarize(rows,[[5,10]]),/complete CPU/);
  rows[0].counts.SpringBoard.decoded++;
  assert.throws(()=>summarize(rows,[[4,9]]),/totals/);
  rows[0].leaders.other.UIKit.foreignJitOnly++;
  assert.throws(()=>summarize(rows,[[4,9]]),/counters/);
  assert.throws(()=>trackLeaders(0),/limit/);
});
