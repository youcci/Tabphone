// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trackLeaders} from './leaders.mjs';
import {unpack,describe,report} from './report-reasons.mjs';

const cache='/test/dyld_shared_cache_arm64e.01',index={'.01':[[512,8192,'UIKit']]};
function detail(tag=1,loss=0,progress=0,op=1,length=6){
  return tag+loss*16+(length-1)*256+progress*16384+18*524288+op*16777216;
}
test('JIT fields separate handbacks, cold blocks and released code',()=>{
  assert.deepEqual(unpack(4*detail(2,0,0,89,64)+3),{reason:'dynamicReturn',loss:'unknown',
    op:'generic',heat:0,shift:18,length:64,countdown:false,history:'local'});
  const c=unpack(4*detail(1,4,8)+1);
  assert.equal(c.loss,'pool');
  assert.equal(c.heat,8);
  assert.equal(c.history,'otherProcess');
  for(const key of [0,null,0.5,2**34,4*detail(0),4*detail(1,9),4*detail(2,4),
    4*detail(3,0,9),4*detail(1,1,29),4*detail(1,0,9,221)])assert.throws(()=>unpack(key));
});
function trial(){
  const {observe,take}=trackLeaders();
  function post(pid,cpu,kind='decoded',word=detail()){
    observe(index,cache,6125n,kind,'SpringBoard',pid,pid,cpu,word);
  }
  post(91412,3);
  post(71814,1,'compiled',0);
  take();
  post(91412,2,'decoded',detail(1,1,14));
  post(91412,3,'compiled',0);
  post(91412,2,'decoded',detail(1,0,9));
  post(91412,3,'decoded',detail(2,0,0,4));
  post(91412,3,'decoded',detail(1,5,5));
  return {started:10,at:12,leaders:take(),counts:{SpringBoard:{decoded:4,compiled:1}},components:{UIKit:{total:5}}};
}
test('reason buckets reconcile with leader observations and omit identifying details',()=>{
  const row=trial();
  const out=describe([row],[[9,13]]);
  assert.equal(out.samples,5);
  assert.equal(out.all.priorCompiled,4);
  assert.deepEqual(out.all.countdownLoss,{replaced:1,unknown:1,ring:1});
  assert.deepEqual(out.all.countdownHistory,{otherProcess:1,sameProcessElsewhere:1,local:1});
  assert.deepEqual(out.all.handedOps,{add_i:1});
  assert.equal(out.components[0].name,'UIKit');
  assert.doesNotMatch(JSON.stringify(out),/91412|71814|6125|dyld_shared/);
});
test('unmatched samples, incomplete trials and bad counts are rejected',()=>{
  const row=trial();
  assert.throws(()=>describe([row],[[11,15]]),/complete CPU/);
  assert.throws(()=>report([row],{},{}),/full diagnostic/);
  const histogram=row.leaders['home main'].UIKit.reasons;
  const key=Object.keys(histogram)[0];
  histogram[key]=0;
  assert.throws(()=>describe([row],[[9,15]]),/Invalid reason/);
  delete histogram[key];
  assert.throws(()=>describe([row],[[9,15]]),/reconcile/);
});
