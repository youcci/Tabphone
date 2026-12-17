// SPDX-License-Identifier: AGPL-3.0-only
// Combine two check-interpreter runs with the CPU order reversed. Compare
// per-pair throughput in a fixed direction, keeping each trial's raw order.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {median} from './client.mjs';

const paths=process.argv.slice(2);
assert.equal(paths.length,2,'Provide forward and reversed JSON results');
const [forward,reverse]=paths.map(path=>JSON.parse(readFileSync(path,'utf8')));
for(const key of ['browser','guestJIT','measuredPairs','warmupPairs','order'])
  assert.equal(forward[key],reverse[key],key);
const {base,trial,...assets}=forward.hashes;
const regions=forward.regions===true;
assert.equal(forward.regions,reverse.regions);
assert.equal(forward.dispatch,reverse.dispatch);
assert.equal(forward.isolated,reverse.isolated);
if(forward.isolated)assert.ok(forward.dispatch);
if(forward.dispatch){
  const methods=forward.runs.filter(r=>r.args[0].startsWith('dispatch'));
  assert.deepEqual(methods.map(r=>r.args),[['dispatch8'],['dispatch64'],['dispatch1024']]);
  for(const [i,n] of [8,64,1024].entries())assert.equal(methods[i].checksum,String(524288*(n+21)));
  const names=['colliding','separate','isolatedConflict','isolatedSeparate'];
  const layouts=forward.runs.filter(r=>names.includes(r.args[0]));
  assert.deepEqual(layouts.map(r=>r.args),names.slice(0,forward.isolated?4:2).map(n=>[n]));
  for(const row of layouts)assert.equal(row.instructions,layouts[0].instructions);
  for(const row of layouts)assert.equal(row.checksum,String(15*(524288*3+2048*7)));
}
if(regions){
  assert.ok(forward.guestJIT);
  assert.deepEqual(forward.runs.slice(-2).map(r=>r.args),[['neighbors'],['departing']]);
}
assert.notEqual(base,trial);
assert.deepEqual(reverse.hashes,{...assets,base:trial,trial:base});
assert.equal(forward.runs.length,reverse.runs.length);
assert(forward.runs.length>0&&forward.measuredPairs>0);

function ratios(record,reversed){
  assert.equal(record.mips.length,forward.measuredPairs);
  if(forward.guestJIT){
    assert.equal(record.compiled.length,forward.measuredPairs);
    for(const pair of record.compiled){
      assert.equal(pair.length,2);
      if(regions||forward.dispatch){
        for(const m of pair)for(const v of [m.modules,m.bytes])
          assert.ok(Number.isSafeInteger(v)&&v>0,'Missing JIT module count or size');
      }else assert.deepEqual(pair[0],pair[1],'Different module counts or sizes');
    }
  }
  return record.mips.map(pair=>{
    assert.equal(pair.length,2);
    assert(pair.every(x=>Number.isFinite(x)&&x>0));
    return reversed?pair[0]/pair[1]:pair[1]/pair[0];
  });
}
const percent=samples=>Number((100*(median(samples)-1)).toFixed(2));
const results=forward.runs.map((r,i)=>{
  const other=reverse.runs[i];
  for(const key of ['args','instructions','checksum'])assert.deepEqual(r[key],other[key],key);
  const a=ratios(r,false),b=ratios(other,true);
  const code=forward.guestJIT&&(regions||forward.dispatch)?[0,1].map(i=>{
    const records=[...r.compiled.map(p=>p[i]),...other.compiled.map(p=>p[1-i])];
    return {engine:i?'trial':'base',medianModules:median(records.map(m=>m.modules)),
      medianBytes:median(records.map(m=>m.bytes))};
  }):undefined;
  return {args:r.args,instructions:r.instructions,pairs:a.length+b.length,code,
    forwardPercent:percent(a),reversePercent:percent(b),combinedPercent:percent([...a,...b])};
});
console.log(JSON.stringify({browser:forward.browser,guestJIT:forward.guestJIT,base,trial,results},null,2));
