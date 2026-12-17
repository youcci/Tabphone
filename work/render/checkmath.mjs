import fs from 'node:fs';
import assert from 'node:assert/strict';
const {instance:{exports:{verify,memory,resample,pack}}}=await WebAssembly.instantiate(fs.readFileSync('graphics/math/target/wasm32-unknown-unknown/release/verify_pixels.wasm'));
const p=memory.grow(40)*65536;
const a=new Uint8Array(memory.buffer,p,2<<20);
let total=0;
for(const width of [1,2,7,8,9,13,16,27,64,127,128,255,256,257,640,1024]){
 const n=width*Math.floor(65536/width), bytes=8*n;
 for(let j=0;j<bytes;j++)a[j]=(j*13+(j>>10)*27+(j>>5)*17)&255;
 for(let i=0;i<n;i++){a[4*i+3]=i>>8;a[4*(i+n)+3]=i&255;}
 const orig=a.slice(0,bytes);
 const qc=verify(p,n,width);
 let sat=false;
 for(let j=0;j<4*n;j++){
  const want=orig[j]+Math.round(orig[j+4*n]*(255-orig[(j&~3)+3])/255);
  if(want>255 && Math.floor(j/4)%width<(width&~7))sat=true;
  assert.equal(a[j],Math.min(255,want));
 }
 assert.equal(qc,+sat);
 total+=n;
}
let k=0;
const data=new DataView(memory.buffer,p);
for(let bits=0;bits<65536;bits++)if((bits&0x7c00)!==0x7c00)data.setUint16(2*k++,bits,true);
const reference=Array.from({length:k},(_,i)=>data.getFloat16(i*2,true));
verify(p,k,0);
for(let i=0;i<k;i++)assert.equal(data.getFloat32(i*4,true),reference[i]);
console.log('Wasm pixel checks',total,'source-over pixels, 16 row widths, saturation and scalar tails,',k,'half conversions.');
const count=65536, want=new Uint8Array(count*4);
for(let i=0;i<count;i++){
  const j=20*i,x=i&255,y=i>>8;
  for(let k=0;k<16;k++)a[j+k]=(i*213+k*67+(i>>7))&255;
  a[j+16]=x; a[j+17]=y;
  const mix=(l,r,t)=>Math.floor(((256-t)*l+t*r+128)/256);
  for(let c=0;c<4;c++){
    const u=j+c;
    want[i*4+c]=mix(mix(a[u],a[u+8],y),mix(a[u+4],a[u+12],y),x);
  }
}
resample(p,count);
assert.deepEqual(a.slice(0,4*count),want);
console.log('Verified all 65,536 pairs of 8-bit interpolation weights in Wasm.');
const f=new Float32Array(memory.buffer,p,256000),h=new Float16Array(memory.buffer,p,256000);
f.set(reference);
assert.equal(pack(p,reference.length),0);
for(let i=0;i<reference.length;i++)assert.equal(h[i],reference[i]);
const ties=[];
for(let i=0;i<0x7bff;i++){
 const a=(reference[i]+reference[i+1])/2;
 ties.push(a,-a);
}
f.set(ties);
const expected=Float16Array.from(ties);
assert.equal(pack(p,ties.length),1);
for(let i=0;i<ties.length;i++)assert.equal(h[i],expected[i]);
for(const bad of [Infinity,-Infinity,NaN,70000,2**-130]){
 f[0]=bad;
 assert.equal(pack(p,1),2);
}
console.log('Verified finite halves, halfway rounding cases, inexact status, invalid input fallback in Wasm.');
