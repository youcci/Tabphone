import fs from 'node:fs'; import assert from 'node:assert/strict';
const wasm=new WebAssembly.Module(fs.readFileSync('perf/cases.wasm'));
const mem=new WebAssembly.Memory({initial:20,maximum:65536,shared:true});
const runtime=new WebAssembly.Module(fs.readFileSync('perf/runtime.wasm'));
const env={mem};for(const i of WebAssembly.Module.imports(runtime))if(i.kind==='function')env[i.name]=()=>{throw Error(i.name)};
const rt=new WebAssembly.Instance(runtime,{env}).exports;
const m=new WebAssembly.Instance(wasm,{env:{mem},rt}).exports;
const view=new DataView(mem.buffer);const w=(i,v)=>view.setBigUint64(i,v,true),r=i=>view.getBigUint64(i,true);
const tlb=1024+32768*16+16;
const data=0x100000;
let count=0;
for(let size=0;size<=3;size++)for(let op=0;op<7;op++)for(const match of [true,false]){
 const mask=(1n<<BigInt(8<<size))-1n;
 const initial=0x7f713537012345efn;
 const old=initial&mask,src=match?0xeeddaa2334567871n&~mask|old:0xabcdef1234567871n;
 const update=0x12131415n;
 const val=[match?update:old,match?update:old,old+src,old&~src,old^src,old|src,src][op];
 w(8,update);w(16,4096n);w(24,src);w(256,0x400000n);w(264,0n);w(288,5000n);w(data,initial);
 for(let i of [tlb,tlb+32768]){w(i,4096n);w(i+8,BigInt(data-4096))}
 m['b'+(size*7+op)](0);
 assert.equal(r(data),(initial&~mask)|(val&mask),'memory '+size+' '+op);
 assert.equal(r(op<2?24:8),old,'result '+size+' '+op);
 for(let offset of [tlb,tlb+32768]){
   w(offset,2048n);w(data,initial);w(8,update);w(24,src);w(264,0n);
   m['b'+(size*7+op)](0);
   assert.equal(r(data),initial);assert.equal(r(24),src);assert.equal(r(8),update);assert.equal(r(264),0n);
   w(offset,4096n)
 }
 count++;
}
console.log(count,'Wasm atomic test cases passed with and without TLB hits');
