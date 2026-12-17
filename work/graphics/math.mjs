import fs from 'node:fs';
import assert from 'node:assert/strict';
const {instance:{exports:{verify,memory}}}=await WebAssembly.instantiate(fs.readFileSync('graphics/math/target/wasm32-unknown-unknown/release/verify_pixels.wasm'));
const p=memory.grow(20)*65536;
const a=new Uint8Array(memory.buffer,p,1<<20);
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
