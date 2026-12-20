// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isYCbCrFormat,planeLayout,syncYCbCr} from './ycbcr.mjs';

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

test('supports 502..510, 520..530 (packed & sRGB), and 540..545 (bi-planar RGB8/10 incl. 542)',()=>{
  for(const f of [500,502,503,505,506,507,508,509,510,520,522,523,525,526,527,528,529,530,540,541,542,543,544,545])
    assert.equal(isYCbCrFormat(f),true);
  assert.equal(isYCbCrFormat(501),false);
  assert.equal(isYCbCrFormat(80),false);

  // 542: Apple private 8-bit 4:4:4 two-plane format (RGB8_444_2P -> raw codes R=Cr,G=Y,B=Cb) + P3_D65 matrix 6 & RenderBox _RB4
  const a542=planeLayout(facts({64:542,40:0,48:16,120:0x34343466,136:128,144:32,152:6}),400);
  assert.equal(a542.pixelFormat,542);
  assert.equal(a542.codes,true);
  assert.equal(a542.y.end,6*16+13);
  assert.equal(a542.uv.end,128+6*32+26);
  assert.equal(a542.params[11],32); // codes=32
  assert.equal(a542.full,true);
  const a542rb=planeLayout(facts({64:542,40:0,48:16,120:0x5f524234,136:128,144:32,152:0}),400);
  assert.equal(a542rb.pixelFormat,542);
  assert.equal(a542rb.codes,true);
  assert.equal(a542rb.full,true);

  // 508: 10-bit packed 4:2:0 (3 codes per u32: ceil(13/3)*4 = 20 B/row; 14 chroma codes -> ceil(14/3)*4 = 20 B/row)
  const a508=planeLayout(facts({64:508,40:0,48:24,120:0x70343230,136:256,144:24}),400);
  assert.equal(a508.packed,true);
  assert.equal(a508.y.end,6*24+20);
  assert.equal(a508.uv.end,256+3*24+20);
  assert.equal(a508.params[11],23); // subX=1|subY=2|deep=4|packed=16

  // 503: 8-bit 4:4:4 (13x7 -> y=13 bytes/row, uv=26 bytes/row, 7 rows each)
  const a444=planeLayout(facts({64:503,40:0,48:16,120:0x34343476,136:128,144:32}),400);
  assert.equal(a444.y.end,6*16+13);
  assert.equal(a444.uv.end,128+6*32+26);
  assert.equal(a444.params[11],0); // subX=0, subY=0, deep=0, srgb=0
  assert.equal(a444.full,false);

  // 502: 8-bit 4:2:2 (13x7 -> y=13, uv=14 bytes/row, 7 rows)
  const a422=planeLayout(facts({64:502,40:0,48:16,120:0x34323266,136:128,144:16}),300);
  assert.equal(a422.uv.end,128+6*16+14);
  assert.equal(a422.params[11],1); // subX=1

  // 505: 10-bit 4:2:0 P010 (13x7 -> y=26 bytes/row * 7, uv=28 bytes/row * 4)
  const a10=planeLayout(facts({64:505,40:0,48:32,120:0x78343230,136:256,144:32}),400);
  assert.equal(a10.deep,true);
  assert.equal(a10.y.end,6*32+26);
  assert.equal(a10.uv.end,256+3*32+28);
  assert.equal(a10.params[11],7); // subX=1|subY=2|deep=4

  // 523: sRGB 8-bit 4:4:4
  const s444=planeLayout(facts({64:523,40:0,48:16,120:0x34343466,136:128,144:32}),400);
  assert.equal(s444.srgb,true);
  assert.equal(s444.params[11],8);

  // High-res 4320x3240 4:4:4 full-range (Apple Freeform splash artwork)
  const ff=planeLayout(facts({64:503,40:0,48:4352,72:4320,76:3240,120:0x34343466,128:4320,132:3240,136:16<<20,144:8640}),48<<20);
  assert.equal(ff.width,4320);
  assert.equal(ff.height,3240);
  assert.equal(ff.full,true);
});

test('reject unsupported planes, dimensions, pitches, ranges and matrices',()=>{
  for(const invalid of [{48:12},{60:1},{68:4},{80:2},{84:0},{88:2},{92:4},{120:0x34343466},
    {124:1},{128:12},{132:8},{136:117},{144:13},{148:1},{152:7},{156:1},{72:8193,128:8193},
    {64:503,120:0x34323066},{64:505,120:0x34323066}])
    assert.throws(()=>planeLayout(facts(invalid),262),/YCbCr/);
  assert.throws(()=>planeLayout(facts(),261),/extent/);
  assert.throws(()=>planeLayout(facts({44:0x10000000}),262),/overflow/);
  assert.throws(()=>planeLayout(new DataView(facts().buffer,0,120),262),/descriptor/);
  assert.throws(()=>syncYCbCr(null,null,true),/read-only/);
});
