// SPDX-License-Identifier: AGPL-3.0-only
// What a small ObjC method costs when many of them are live. A driver calls N
// methods in turn. Each is reached through a selector stub and objc_msgSend, calls
// a getter the same way, and retains and releases the result through the shared
// cache's branch islands: about 122 instructions, in 18 blocks without leaf
// inlining. Code is laid out as in the iOS shared cache: one copy of objc_msgSend at
// offset 0x800 of every 128 MiB. With --regions 6 the classes are spread over six of
// these.
//   node bench-objc-synthetic.mjs v26=A.wasm 1a=B.wasm 1a+1b=C.wasm [--methods 200,800] [--regions 1,6]
// A, B, C: bin/kwemu-harness-jit.wasm (as built, or lowered to memory32 like the
// kernel: build-jit-emitter.sh) of trees built with
//   zig build -Dkwemu-jit=true -Dkwemu-jit-threshold=2048 -Dkwemu-atomics=true -Dkwemu-stats=false
// Fails if an engine is over 5% slower than the first one, or if the guest's memory
// or instruction count differ between engines or between interpreted and compiled.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setFlagsFromString} from 'node:v8';

setFlagsFromString('--no-liftoff'); // optimized code from the start, in every engine

const option=(name,value)=>{const at=process.argv.indexOf(name);return (at<0?value:process.argv[at+1]).split(',').map(Number);};
const engines=process.argv.slice(2).filter(arg=>arg.includes('=')).map(arg=>{
  const at=arg.indexOf('=');
  return {name:arg.slice(0,at),module:new WebAssembly.Module(readFileSync(arg.slice(at+1)))};
});
assert(engines.length,'usage: node bench-objc-synthetic.mjs NAME=harness.wasm ...');

// ---- the guest ------------------------------------------------------------------
const at26=(from,to)=>(to-from)/4&0x3ffffff;
const b=(from,to)=>0x14000000|at26(from,to),bl=(from,to)=>0x94000000|at26(from,to);
const adrp=(rd,from,to)=>{const p=Math.floor(to/4096)-Math.floor(from/4096);return 0x90000000|(p&3)<<29|(p>>2&0x7ffff)<<5|rd;};
const add=(rd,rn,imm)=>0x91000000|imm<<10|rn<<5|rd,sub=(rd,rn,imm)=>0xd1000000|imm<<10|rn<<5|rd;
const ldr=(rt,rn,offset)=>0xf9400000|offset/8<<10|rn<<5|rt,str=(rt,rn,offset)=>0xf9000000|offset/8<<10|rn<<5|rt;
const mov=(rd,rm)=>0xaa0003e0|rm<<16|rd,movz=(rd,value)=>0xd2800000|value<<5|rd,movk=(rd,value,half)=>0xf2800000|half<<21|value<<5|rd;
const cbnz=(rt,from,to)=>0xb5000000|((to-from)/4&0x7ffff)<<5|rt;
const br16=0xd61f0200,ret=0xd65f03c0,svc=0xd4000001,brk=0xd4200000;
const address=(rd,va)=>[movz(rd,va&0xffff),movk(rd,Math.floor(va/2**16)&0xffff,1),movk(rd,Math.floor(va/2**32),2)];
const island=(from,to)=>[adrp(16,from,to),add(16,16,to%4096),br16];
// The fast paths of iOS 26's objc_msgSend (to its probe loop's end), objc_retain_x20
// and objc_release_x20, word for word. Their slow paths are not here: BRK.
const msgSend=`f100001f 5400068d f940000e 927dcdd0 aa0003ea f2ed5c2a d503201f aa1003ef f9400a0b 3700030b 9240bd6a d370fd6b
  ca411c2c 0a0b018c 8b0c114d a8ff25b1 eb01013f 54000081 ca01014a ca10014a d61f0220 b4002269 eb0a01bf 54ffff02 8b0b114d
  8b0c114c a8ff25b1 eb01013f 54fffec0 f100013f fa4c11a0 54ffff68`;
const retain20=`ea140280 54ffdbad f9400290 927d9e11 f9401231 3617d9f1 3607dad0 d377fe11 b4ffdad1 d2e02011 ab110211 54ffda42
  aa1003e1 c8b07e91 eb10003f 54fffe81 d65f03c0`;
const release20=`ea140280 54ffb2ed f9400290 927d9e02 f9401051 36100331 360003b0 d377fe11 b4ffb211 f100063f 54000260 d2e02011
  cb110211 aa1003e1 c8b0fe91 eb10003f 54fffe61 d377fe31 b4000051 d65f03c0`;
const words=text=>text.trim().split(/\s+/).map(word=>parseInt(word,16));

function guest(methods,regions,rounds,phases){
  const region=r=>0x188000000+r*0x8000000,libobjc=0x180405000,data=0x1f0000000;
  const segments=[];
  const code=(va,list)=>{segments.push({va,flags:5,bytes:new Uint8Array(Uint32Array.from(list).buffer)});return va;};
  const padded=(va,offset,list)=>code(va,[...Array(offset/4).fill(brk),...list,...Array(256).fill(brk)])+offset;
  const memory=new DataView(new ArrayBuffer(0x100000));
  const put=(va,value)=>memory.setBigUint64(va-data,BigInt(value),true);
  let free=data+16;
  const alloc=size=>{const va=free;free+=size;assert(free<=data+memory.byteLength);return va;};

  const retain=padded(libobjc,0x6f0,words(retain20)),release=padded(libobjc+0x1000,0x2f4,words(release20));
  const sends=[],getters=[],helpers=[];
  // A class with these methods in a cache of 16 buckets, filled like objc4 does.
  const cls=entries=>{
    const at=alloc(64),buckets=alloc(256),used=new Set();
    for(const [sel,imp] of entries){
      let i=Number((BigInt(sel)^BigInt(sel)>>7n)&15n);
      while(used.has(i))i=i-1&15;
      used.add(i);put(buckets+16*i,imp);put(buckets+16*i+8,sel);
    }
    put(at+16,15n<<48n|BigInt(buckets));put(at+32,4); // bit 2: the default retain and release
    return at;
  };
  const isa=at=>5n<<56n|BigInt(at)|1n;
  const selector=index=>0x1e8000000+index*20;
  for(let r=0;r<regions;r++){
    const base=region(r),far=r*0x3000; // the regions share no other exec-TLB set
    sends[r]=padded(base,0x800,words(msgSend));
    const stub=base+0x110000+far+0x180,islands=base+0x100000+far+0x240; // off the page start, like 99% of the real ones
    const imp=code(base+0x180000+far,[ldr(0,0,16),ret]);
    code(stub,[adrp(1,stub,selector(0)),add(1,1,selector(0)%4096),b(stub+8,sends[r])]);
    code(islands,[...island(islands,retain),...island(islands+12,release)]);
    helpers[r]={stub,retain:islands,release:islands+12};
    getters[r]=cls([[selector(0),imp],...Array.from({length:7},(_,i)=>[selector(5000+i),brk])]);
  }
  // Eight methods to a class, a class to a region. The driver goes from class to class.
  const text=Array.from({length:regions},(_,r)=>({va:region(r)+0x200000+r*0x40000,list:[]}));
  const receivers=alloc(8*methods),objects=alloc(96*methods),imps=[],classes=Math.ceil(methods/8);
  for(let i=0;i<methods;i++){
    const r=i%classes%regions,{va,list}=text[r],{stub,retain,release}=helpers[r],at=va+4*list.length;
    imps[i]=at;
    list.push(0xa9be4ff4,0xa9017bfd,0x910043fd, // stp x20, x19, [sp, #-32]!; stp x29, x30, [sp, #16]; add x29, sp, #16
      mov(19,0),ldr(0,19,8),bl(at+20,stub),mov(20,0),bl(at+28,retain),
      ldr(8,19,24),add(8,8,i+1),str(8,19,24),bl(at+44,release),
      0xa9417bfd,0xa8c24ff4,ret); // ldp x29, x30, [sp, #16]; ldp x20, x19, [sp], #32
    const self=objects+96*i;
    put(receivers+8*i,self);
    put(self+8,self+32);put(self+32,isa(getters[r]));put(self+48,self+64);put(self+64,isa(getters[r]));
  }
  for(let k=0;k<classes;k++){
    const own=imps.map((_,i)=>i).filter(i=>i%classes===k),at=isa(cls(own.map(i=>[selector(i+1),imps[i]])));
    for(const i of own)put(objects+96*i,at);
  }
  for(const {va,list} of text)if(list.length)code(va,list);
  const stubs=region(0)+0x500000,driver=region(0)+0x400000,start=region(0)+0x3f0000;
  code(stubs,imps.flatMap((_,i)=>[adrp(1,stubs+12*i,selector(i+1)),add(1,1,selector(i+1)%4096),b(stubs+12*i+8,sends[0])]));
  code(driver,[0xa9bf7bfd,...imps.flatMap((_,i)=>[ldr(0,21,8*i),bl(driver+8+8*i,stubs+12*i)]),0xa8c17bfd,ret]);
  const main=[...address(21,receivers),movz(23,phases)];
  const phase=main.length;main.push(movz(22,rounds));
  const round=main.length;main.push(bl(start+4*round,driver),sub(22,22,1),cbnz(22,start+4*(round+2),start+4*round));
  const write=(va,size)=>[movz(0,1),...address(1,va),...address(2,size),movz(8,64),svc];
  main.push(...write(data,1),sub(23,23,1));
  main.push(cbnz(23,start+4*main.length,start+4*phase),...write(data,memory.byteLength),movz(0,0),movz(8,93),svc);
  code(start,main);
  segments.push({va:data,flags:6,bytes:new Uint8Array(memory.buffer)});

  const head=64+56*segments.length,size=segments.reduce((sum,{bytes})=>sum+bytes.length,head);
  const file=new Uint8Array(size),view=new DataView(file.buffer);
  file.set([0x7f,0x45,0x4c,0x46,2,1,1]);
  view.setUint16(16,2,true);view.setUint16(18,183,true);view.setBigUint64(24,BigInt(start),true);
  view.setBigUint64(32,64n,true);view.setUint16(54,56,true);view.setUint16(56,segments.length,true);
  let offset=head;
  segments.forEach(({va,flags,bytes},i)=>{
    const header=64+56*i;
    view.setUint32(header,1,true);view.setUint32(header+4,flags,true);
    [offset,va,va,bytes.length,bytes.length].forEach((value,k)=>view.setBigUint64(header+8+8*k,BigInt(value),true));
    file.set(bytes,offset);offset+=bytes.length;
  });
  return file;
}

// ---- one run --------------------------------------------------------------------
const AVAILABLE=1,MEM32=2,TABLE=16,SIMD=32,TAIL=128,V2=256,CHAIN=512,WIDE=1024;
function run(module,image,compiled){
  let memory,table,err='',state=null,compiles=0,bytes=0;
  const marks=[],stubs=new Map();
  const {exports}=new WebAssembly.Instance(module,{
    env:{
      host_write(fd,ptr,length){
        const text=Buffer.from(memory.buffer,Number(ptr),Number(length));
        if(fd===2)err+=text;
        else if(text.length===1)marks.push(performance.now());
        else state=Buffer.concat([state??Buffer.alloc(0),text]);
      },
      host_now_ns:()=>performance.now()*1e6,
    },
    unkernel:{
      kw_host_jit_caps:()=>compiled?AVAILABLE|TABLE|SIMD|TAIL|V2|CHAIN|WIDE|(typeof table.length==='bigint'?0:MEM32):0,
      kw_host_jit_compile(ptr,length,slot){
        const source=new Uint8Array(memory.buffer,Number(ptr),Number(length)).slice();
        const {f}=new WebAssembly.Instance(new WebAssembly.Module(source),{env:{memory,table}}).exports;
        if(!stubs.has(slot))stubs.set(slot,table.get(index(slot)));
        table.set(index(slot),f);
        compiles++;bytes+=source.length;
        return 0;
      },
      kw_host_jit_free(slot){table.set(index(slot),stubs.get(slot));stubs.delete(slot);},
    },
  });
  ({memory,__indirect_function_table:table}=exports);
  const index=typeof table.length==='bigint'?BigInt:Number;
  const at=Number(exports.kwh_buf(BigInt(image.length+1)));
  new Uint8Array(memory.buffer).set(image,at);
  const status=exports.kwh_run(BigInt(image.length),1n,1);
  assert.equal(status,0,err);
  return {marks,state,compiles,bytes,live:stubs.size,retired:/instret=(\d+)/.exec(err)[1]};
}

// ---- the table --------------------------------------------------------------------
const tail=8; // the last phases, the best of which counts: regions still grow now and then
let failed=false;
for(const methods of option('--methods','200,800'))for(const regions of option('--regions','1,6')){
  const rounds=Math.ceil(64000/methods),image={};
  for(const compiled of [false,true]){
    // Enough passes for the compile threshold and for regions to grow.
    const phases=compiled?Math.ceil(9000/rounds)+tail:tail+2;
    image[compiled]=guest(methods,regions,rounds,phases);
    let first,base;
    const cells=engines.map(({name,module})=>{
      const result=run(module,image[compiled],compiled),{marks,state,retired}=result;
      if(first)assert.deepEqual({state,retired},first,`${name}: the guest ran differently`);
      else first={state,retired};
      const used=marks.slice(-tail-1);
      const ns=Math.min(...used.slice(1).map((at,i)=>at-used[i]))*1e6/(rounds*methods);
      base??=ns;
      if(ns>base*1.05)failed=true;
      return `${name} ${ns.toFixed(0)} ns (${(base/ns).toFixed(2)}x)`+(compiled?
        `, ${result.live} modules, ${(result.bytes/1024).toFixed(0)} KiB in ${result.compiles} compiles`:'');
    });
    console.log(`${String(methods).padStart(4)} methods, ${regions} region${regions>1?'s':' '}, ${compiled?'compiled   ':'interpreted'}  ${cells.join('  |  ')}`);
  }
}
if(failed)console.log('SLOWER than the first engine by more than 5%');
process.exit(failed?1:0);
