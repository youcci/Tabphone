// SPDX-License-Identifier: AGPL-3.0-only
// jit-emitter.wasm against the engine it was built with. Guests run in the
// engine's test harness, whose host gets every region twice: it declines the
// descriptor, so the vCPU emits the module itself, and the emitter must have
// made the same bytes. Then the guests run on the emitter's modules alone and
// must print, return and retire what the interpreter does.
//   bash build-jit-emitter.sh && node test-v26-emitter.mjs
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {CAP_EMIT,REGION,createEmitter,isRegion,stampOf} from './jit-emitter.mjs';

const dir=new URL('tmp/harness-v26-emitter/',import.meta.url);
const load=name=>new WebAssembly.Module(readFileSync(new URL(name,dir)));
const emitter=createEmitter(new WebAssembly.Module(readFileSync(new URL('jit-emitter.wasm',import.meta.url))));
const engines={64:load('jit.wasm'),32:load('jit32.wasm')};
const guests=[
  ['hello','x','y z'],['inttest'],['simdmovetest'],['cryptotest'],['atomictest'],['lsetest'],
  ['simdtest'],['fptest'],['simdfptest'],['bench','200000','2','20'],['kbench','interp','2'],['kbench','fp','1'],
].map(args=>({args,image:readFileSync(new URL(`${args[0]}.elf`,dir))}));

const AVAILABLE=1,MEM32=2,EAGER=4,SHARED=8,TABLE=16,SIMD=32,FMA=64,TAIL=128,V2=256,CHAIN=512,WIDE=1024;
const base=AVAILABLE|TABLE,modern=base|SIMD|TAIL|V2|CHAIN;
const buffer=65024; // the vCPU's emit buffer
const totals={pairs:0,overflows:0,region:0,module:0,vcpuMs:0,workerMs:0,near:0};
const kept=[],shapes=new Map();

// install: run compiled code. Otherwise only compare: the caps describe an
// engine this harness is not, and the stubs keep the guest interpreted.
function run({args,image},{caps,install,only}){
  let out='',err='',memory,table,pending=null;
  const {exports}=new WebAssembly.Instance(engines[caps&MEM32&&install?32:64],{
    env:{
      host_write(fd,ptr,length){
        const text=Buffer.from(memory.buffer,Number(ptr),Number(length)).toString();
        if(fd===2)err+=text;else out+=text;
      },
      host_now_ns:()=>performance.now()*1e6,
    },
    unkernel:{
      kw_host_jit_caps:()=>caps,
      kw_host_jit_free(slot){if(install)table.set(index(slot),stubs.get(slot));},
      kw_host_jit_compile(ptr,length,slot,flags){
        const now=performance.now();
        let bytes=new Uint8Array(memory.buffer,Number(ptr),Number(length)).slice();
        assert.equal(isRegion(bytes),!!(flags&REGION));
        if(flags&REGION){
          assert.equal(stampOf(bytes),emitter.stamp);
          assert(!pending||pending.module.length>buffer,'the vCPU dropped a region that fits');
          const module=emitter.toModule(bytes);
          if(only)bytes=module;
          else{
            remember(bytes,module);
            pending={region:bytes,module,at:0};
            totals.workerMs+=performance.now()-now;
            pending.at=performance.now();
            return -1;
          }
        }else if(pending){
          totals.vcpuMs+=now-pending.at;
          compare(pending,bytes);
          pending=null;
        }
        if(install){
          if(!stubs.has(slot))stubs.set(slot,table.get(index(slot)));
          const {f}=new WebAssembly.Instance(new WebAssembly.Module(bytes),{env:{memory,table}}).exports;
          table.set(index(slot),f);
        }
        return 0;
      },
    },
  });
  const stubs=new Map();
  ({memory,__indirect_function_table:table}=exports);
  const index=typeof table.length==='bigint'?BigInt:Number;
  const argv=Buffer.from([...args,''].join('\0'));
  const at=Number(exports.kwh_buf(BigInt(image.length+argv.length)));
  const heap=new Uint8Array(memory.buffer);
  heap.set(image,at);heap.set(argv,at+image.length);
  const status=exports.kwh_run(BigInt(image.length),BigInt(argv.length),1);
  return {status,out,retired:/instret=(\d+)/.exec(err)?.[1]};
}

function compared({pairs,overflows,near}){
  const n=totals.pairs-pairs;
  return `${n} modules identical, ${totals.overflows-overflows} too large for the vCPU, ${(100*(totals.near-near)/n).toFixed(0)}% of size guesses within 2x`;
}

function remember(region,module){
  if(kept.length<4000)kept.push({region,module});
  // One op of each kind, and of each encoding group the interpreter handles.
  const view=new DataView(region.buffer),n=view.getUint16(12,true);
  for(let at=48+32*n;at<region.length;at+=16){
    const kind=region[at],key=kind<<11|(view.getUint32(at+4,true)>>>21);
    if(!shapes.has(key))shapes.set(key,region.subarray(at,at+16));
  }
}

function compare({region,module},bytes){
  // The vCPU cuts a region that overflows its buffer. The emitter must not.
  if(module.length>buffer){totals.overflows++;return;}
  const same=Buffer.compare(module,bytes)===0;
  if(!same){
    let at=0;while(module[at]===bytes[at])at++;
    assert.fail(`Byte ${at} differs (${module.length} and ${bytes.length} bytes)`);
  }
  totals.pairs++;totals.region+=region.length;totals.module+=module.length;
  // The guess that jitcore.zig `offload` paces region growth by.
  const ratio=Math.min(buffer,5*region.length)/module.length;
  if(ratio>=.5&&ratio<=2)totals.near++;
}

const modes=[
  ['compare v2 chain eager',modern|EAGER,true],
  ['compare v2 chain',modern,true],
  ['compare v1 eager',base|SIMD|EAGER,true],
  ['compare no simd eager',base|V2|EAGER,true],
  ['compare mem32 eager',modern|MEM32|EAGER,true],
  ['compare production caps',modern|MEM32|SHARED|FMA|WIDE|EAGER,false],
  ['compare shared mem64',modern|SHARED|EAGER,false],
  ['emitter only eager',modern|EAGER,true,true],
  ['emitter only',modern,true,true],
];
const parts=3;
if(isMainThread){
  const start=performance.now();
  const results=await Promise.all(Array.from({length:parts},(_,part)=>new Promise((resolve,reject)=>
    new Worker(new URL(import.meta.url),{workerData:part}).on('message',resolve).on('error',reject))));
  for(const result of results){
    console.log(result.lines.join('\n'));
    for(const key in totals)totals[key]+=result.totals[key];
  }
  assert(totals.pairs>1000);
  const each=value=>(value/totals.pairs).toFixed(1);
  console.log(`${totals.pairs} pairs in ${((performance.now()-start)/1000).toFixed(0)} s; per region: `+
    `${each(totals.region)} descriptor bytes, ${each(totals.module)} module bytes, ${each(totals.vcpuMs*1000)} us on the vCPU, `+
    `${each(totals.workerMs*1000)} us in the emitter`);
  process.exit();
}
const lines=[]; // printed by the main thread, whose exit would cut them off
const reference=guests.map(guest=>run(guest,{caps:0}));
for(const [name,caps,install,only] of modes.filter((_,i)=>i%parts===workerData)){
  const start=performance.now(),before={...totals};
  guests.forEach((guest,i)=>assert.deepEqual(run(guest,{caps:caps|CAP_EMIT,install,only}),reference[i],`${name}: ${guest.args}`));
  lines.push(`ok  ${name.padEnd(26)}${only?'same output, status and instruction count':compared(before)} (${((performance.now()-start)/1000).toFixed(1)} s)`);
}

// Nothing may leak from one region into the next.
for(const {region,module} of kept.reverse())assert.equal(Buffer.compare(emitter.toModule(region),module),0);
lines.push(`ok  ${kept.length} regions again, in reverse order`);

// The largest region: 32 members of 65 ops, for one op of every shape. The
// vCPU has already recorded its members, so `out` must hold all of them.
const {region}=kept[0];
let largest=0;
for(const op of shapes.values()){
  const big=new Uint8Array(48+32*32+32*65*16),view=new DataView(big.buffer);
  big.set(region.subarray(0,48));
  view.setUint32(8,modern|MEM32|SHARED|FMA|WIDE,true);view.setUint16(12,32,true);
  for(let m=0;m<32;m++){
    const at=48+32*m,pc=0x100000000n+BigInt(m)*0x400n;
    view.setBigUint64(at,pc,true);view.setBigUint64(at+8,pc+260n,true);
    view.setUint16(at+16,65,true);view.setUint16(at+18,65,true);
  }
  for(let at=48+32*32;at<big.length;at+=16)big.set(op,at);
  largest=Math.max(largest,emitter.toModule(big).length);
}
lines.push(`ok  ${shapes.size} op shapes, largest possible module ${(largest/1024).toFixed(0)} KiB of 4096`);

const damaged=[
  region.subarray(0,40),region.subarray(0,region.length-16),
  ...[[4,0xff],[12,0],[12,33],[48+16,0xff],[region.length-16,0xff]].map(([at,value])=>{
    const copy=region.slice();copy[at]=value===0xff?copy[at]^0xff|0xc0:value;return copy;
  }),
];
for(const bytes of damaged)assert.throws(()=>emitter.toModule(bytes),/Damaged/);
lines.push(`ok  ${damaged.length} damaged regions refused`);

parentPort.postMessage({totals,lines});
