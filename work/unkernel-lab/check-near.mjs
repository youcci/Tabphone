// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trackLeaders} from './leaders.mjs';
import {regionSamples} from './report-near.mjs';

function bin(started,at,compiled,kind='decoded'){
  const tracer=trackLeaders();
  tracer.observe({},'/private',0n,kind,'SpringBoard',41,41,0);
  return {started,at,counts:{SpringBoard:{[kind]:1}},components:{other:{total:1}},
    leaders:tracer.take(),jit:{compiled,freed:0,failed:0,compileMs:compiled*2}};
}

test('global compiler deltas use whole intervals with matching starting counters',()=>{
  const rows=[bin(1,10,3),bin(10,20,7,'compiled'),bin(23,30,17),bin(30,40,18),bin(40,50,21)];
  assert.deepEqual(regionSamples(rows,[[5,40],[42,50]]),{
    sampledMs:27,user:3,compiled:1,decoded:2,decodedPercent:66.67,other:0,
    globalJit:{coveredMs:20,compiled:5,freed:0,failed:0,compileMs:10,modulesPerSecond:250}});
  assert.throws(()=>regionSamples(rows,[[23,30]]),/No matching/);
  assert.throws(()=>regionSamples(rows,[[2,19]]),/No matching/);
});
test('profiles cannot combine missing, overlapping or reset compiler counters',()=>{
  const a=bin(10,20,10),b=bin(20,30,15);
  for(const sample of [bin(20,30,8),{...b,jit:null},{...b,jit:{...b.jit,compileMs:1.5}}])
    assert.throws(()=>regionSamples([a,sample],[[1,40]]),/counters/);
  assert.throws(()=>regionSamples([a,bin(15,35,11)],[[1,40]]),/clocks/);
});
