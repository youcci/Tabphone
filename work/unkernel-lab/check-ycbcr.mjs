// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planeLayout,syncYCbCr} from './ycbcr.mjs';

function facts(fields={}){
  const v=new DataView(new ArrayBuffer(160));
  const values={40:3,48:17,56:1,64:500,68:2,72:13,76:7,80:1,84:1,88:1,92:1,
    120:0x34323066,124:2,128:13,132:7,136:191,144:19,...fields};
  for(const [offset,value] of Object.entries(values))v.setUint32(+offset,value,true);
  return v;
}

test('420f keeps the last partial word and two independent pitch values',()=>{
  const a=planeLayout(facts(),262);
  assert.deepEqual(a.y,{start:3,pitch:17,offset:0,end:118,size:120});
  assert.deepEqual(a.uv,{start:191,pitch:19,offset:188,end:262,size:76});
  assert.deepEqual(a.params.slice(0,4),[3,17,123,19]);
  assert.deepEqual(a.params,planeLayout(facts({152:1}),262).params);
  assert.equal(planeLayout(facts({120:0x34323076,152:3}),262).full,false);
  assert.equal(planeLayout(facts({40:92,136:1}),262).uv.offset,0);
});
test('reject unsupported planes, dimensions, pitches, ranges and matrices',()=>{
  for(const invalid of [{48:12},{60:1},{68:4},{80:2},{84:0},{88:2},{92:4},{120:0x34343466},
    {124:1},{128:12},{132:8},{136:117},{144:13},{148:1},{152:4},{156:1},{72:4097,128:4097}])
    assert.throws(()=>planeLayout(facts(invalid),262),/YCbCr/);
  assert.throws(()=>planeLayout(facts(),261),/extent/);
  assert.throws(()=>planeLayout(facts({44:0x10000000}),262),/overflow/);
  assert.throws(()=>planeLayout(new DataView(facts().buffer,0,120),262),/descriptor/);
  assert.throws(()=>syncYCbCr(null,null,true),/read-only/);
});
