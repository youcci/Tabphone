import {checkHalfSpans} from './span-cases.mjs';
// No guest files or GPU required. Build the production SIMD and row
// functions in isolation so the shipping VM needs no debug exports.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const machine=new URL('../Vetro/crates/vetro-machine/src/blend.rs',import.meta.url);
const code=fs.readFileSync(machine,'utf8');
function section(start,end){
  const i=code.indexOf(start),j=code.indexOf(end,i);
  assert.ok(i>=0&&j>i,'Missing pixel functions at '+start);
  return code.slice(i,j);
}
const dir=fileURLToPath(new URL('../Vetro/target/pixel-tests/',import.meta.url));
fs.mkdirSync(dir,{recursive:true});
fs.writeFileSync(path.join(dir,'pixels.rs'),
  section('fn simd(','// Fixed-point span')+section('fn word(','fn wide(')+section('const SPAN_BYTE:', 'impl Scratch {'));
fs.copyFileSync(new URL('composite.rs',machine),path.join(dir,'composite.rs'));
fs.copyFileSync(new URL('verify-pixels.rs',import.meta.url),path.join(dir,'verify.rs'));
fs.writeFileSync(path.join(dir,'Cargo.toml'),`[workspace]
[package]
name = "verify_pixels"
version = "0.0.1"
edition = "2024"
[lib]
crate-type = ["cdylib"]
path = "verify.rs"
[profile.release]
panic = "abort"
`);
execFileSync('cargo',['build','-Zbuild-std=core','--target','wasm32-unknown-unknown','--release'],{
  cwd:dir,stdio:'inherit',env:{...process.env,RUSTUP_TOOLCHAIN:process.env.RUSTUP_TOOLCHAIN||'nightly-2026-10-25',
    CARGO_TARGET_DIR:path.join(dir,'target'),RUSTFLAGS:'-C target-feature=+simd128,+bulk-memory'}
});
const file=path.join(dir,'target/wasm32-unknown-unknown/release/verify_pixels.wasm');
const {instance:{exports:{luma,colors,verify,memory,resample,resample_half,pack,rows}}}=await WebAssembly.instantiate(fs.readFileSync(file));
const reads=rows();
assert.ok(reads>0&&reads<5886000);
console.log('Verified 3780 transforms,',reads,'reads for 5886000 neighbor pairs.');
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
const wideSamples=checkHalfSpans(a,n=>{resample_half(p,n);return true;});
assert.equal(wideSamples,67968);
console.log('Verified',wideSamples,'half-float samples in Wasm.');

// Permute the bytes in the other channels so swapping lanes cannot
// silently pass. Channel zero covers every (a,b,alpha) combination.
for(let alpha=0;alpha<256;alpha++){
  const n=65536+alpha%4,bytes=4*n;
  const expected=new Uint8Array(bytes);
  const color=Math.imul(alpha,0x01010101)^0xa5673200;
  for(let i=0;i<bytes;i++){
    const c=i&3;
    a[i]=((i>>2)+c*47)&255;
    a[i+bytes]=((i>>10)+c*89)&255;
    a[i+2*bytes]=c===3?alpha:alpha^0xff;
    expected[i]=a[i]*(255-alpha)/256+a[i+bytes]*(alpha+1)/256;
  }
  const sources=a.slice(bytes,3*bytes);
  colors(p,n,0,1);
  assert.deepEqual(a.subarray(0,bytes),expected);
  assert.deepEqual(a.subarray(bytes,3*bytes),sources);
  for(let i=0;i<bytes;i++){
    a[i]=((i>>2)+(i&3)*47)&255;
    expected[i]=a[i]*(((color>>>((i&3)*8))&255)+1)/256;
  }
  colors(p,n,color,0);
  assert.deepEqual(a.subarray(0,bytes),expected);
  assert.deepEqual(a.subarray(bytes,3*bytes),sources);
}
console.log('Verified all 16,777,216 masked channel combinations and 65,536 color products in Wasm, including SIMD tails.');
{
  const words=new Uint32Array(memory.buffer,p,2*65536);
  const expected=new Uint32Array(65536);
  for(let i=0;i<65536;i++){
    const y=i&255;
    const bg=words[i]=(Math.imul(i,0x51000000)&0xff000000)|(y*0x010101);
    const src=words[65536+i]=(i<<16&0xff000000)|(Math.imul(i,0x1234567)&0xffffff);
    const f=(y*(y+1))>>>8;
    const weight=((f*(f+1))>>>8)+1;
    const scale=(pixel,k)=>{
      let result=0;
      for(let j=0;j<32;j+=8)result|=((((pixel>>>j)&255)*k)>>>8)<<j;
      return result;
    };
    const fore=scale(src,weight);
    expected[i]=fore+scale(bg,256-(fore>>>24));
  }
  const input=words.slice(65536);
  luma(p);
  assert.deepEqual(words.subarray(0,65536),expected);
  assert.deepEqual(words.subarray(65536),input);
  console.log('Verified 65,536 luma and alpha pairs with the Wasm fallback.');
}
