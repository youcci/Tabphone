// SPDX-License-Identifier: AGPL-3.0-only
// v30 host, waves 1A and 2B: module coloring, the Instant Boot bell for every engine since v27, the bounded TurboFan wait of
// UI CPUs, background compiles that wait for the end of the boot, and slots whose compile was lost. No browser and no
// guest: the real jit-worker.mjs runs in worker threads, and the JitHost is the one adapter.mjs patches out of the
// pinned SDK. The SDK, the emitter and the harness are gitignored; tests that need them are skipped without them.
//   node --test test-v30-host.mjs
import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import v8 from 'node:v8';
import vm from 'node:vm';
import {Worker as Thread} from 'node:worker_threads';
import {checkGuestVm,selectHostProfile} from './host-scaling.mjs';
import {REGION,createEmitter} from './jit-emitter.mjs';
import {lz4Decompress} from './lz4.mjs';
import {jitCounters,liveHeader} from './modules.mjs';
import {colorWasmModule,dummiesFor} from './wasm-coloring.mjs';

v8.setFlagsFromString('--allow-natives-syntax');
const isTurboFan=new Function('f','return %IsTurboFanFunction(f)');
const at=path=>new URL(path,import.meta.url);
const SDK=existsSync(at('./vendor/js/core/jit.ts'))?false:'needs vendor/js/core/jit.ts';
const HARNESS=['./jit-emitter-v29.wasm','./tmp/harness-v27/jit.wasm'].every(f=>existsSync(at(f)))?false:'needs jit-emitter-v29.wasm and tmp/harness-v27';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const range=(from,to)=>Array.from({length:to-from},(_,i)=>from+i);
const median=list=>[...list].sort((a,b)=>a-b)[list.length>>1];
async function until(what,done,ms=30000){
  const end=performance.now()+ms;
  while(!done()){
    if(performance.now()>end)throw Error('timed out: '+what);
    await sleep(2);
  }
}

// ---- Regions in kwemu's module format, as in test-v27-jit-host.mjs -------------------------------
const uleb=n=>{const out=[];do{const b=n&127;n>>>=7;out.push(n?b|128:b);}while(n);return out;};
const sleb=n=>{const out=[];for(;;){const b=n&127;n>>=7;if((n===0&&!(b&64))||(n===-1&&(b&64)))return [...out,b];out.push(b|128);}};
const section=(id,p)=>[id,...uleb(p.length),...p];
const vec=list=>[...uleb(list.length),...list.flat()];
const text=s=>[...uleb(s.length),...Buffer.from(s)];
const custom=(name,p)=>section(0,[...text(name),...p]);
const HEAD=[0,97,115,109,1,0,0,0];
const REGION_TYPE=[0x60,4,0x7e,0x7e,0x7e,0x7e,1,0x7e];
const TABLE_IMPORT=[...text('env'),...text('table'),1,0x70,0,0];
const IMPORTS=[[...text('env'),...text('memory'),2,3,0,0x80,0x80,4],TABLE_IMPORT];
const GUARD=[0x20,1,0x50,0x04,0x40,0x42,0,0x0f,0x0b]; // if (cpu == 0) return 0
const LOCALS=[2,1,0x7f,13,0x7e];
const code=bodies=>section(10,vec(bodies.map(b=>[...uleb(b.length),...b])));
const wasm=(bodies,extra=[])=>Uint8Array.from([...HEAD,...section(1,vec([REGION_TYPE])),...section(2,vec(IMPORTS)),
  ...section(3,vec(bodies.map(()=>[0]))),...section(7,vec([[...text('f'),0,0]])),...extra,...code(bodies)]);
/** `ops` steps v = (v + load(cpu + 8j)) ^ c on four values. Their xor is stored and returned, so every step shows. */
function work(n,ops){
  const out=[0x20,1,0xa7,0x21,4],v=j=>j%4?4+j%4:0;
  for(let j=0;j<ops;j++)out.push(0x20,v(j),0x20,4,0x29,3,...uleb(8*(j%64)),0x7c,0x42,...sleb(n*131+j),0x85,0x21,v(j));
  return [...out,0x20,4,0x20,0,0x20,5,0x85,0x20,6,0x85,0x20,7,0x85,0x22,0,0x37,3,...uleb(8*(n%64)),0x20,0,0x0b];
}
const region=(n,ops=40)=>wasm([[...LOCALS,...GUARD,...work(n,ops)]]);
// Format v2: the entry's guard calls both clusters with zeros, then it dispatches on x & 1.
const zeroCall=k=>[0x42,0,0x42,0,0x42,0,0x42,0,0x10,...uleb(k),0x1a],args=[0x20,0,0x20,1,0x20,2,0x20,3];
const DISPATCH=[0x20,0,0x42,1,0x83,0x50,0x04,0x40,...args,0x12,1,0x0b,...args,0x12,2,0x0b];
const regionV2=(n,ops=40)=>wasm([
  [0,0x20,1,0x50,0x04,0x40,...zeroCall(1),...zeroCall(2),0x42,0,0x0f,0x0b,...DISPATCH],
  [...LOCALS,...GUARD,...work(n,ops)],[...LOCALS,...GUARD,...work(n+1000,ops)]]);
let sets=0;
/** Regions of one test's own. V8 shares the code of equal modules, and with it the tier that it is in. */
function numbers(){
  const base=1000*++sets;
  return (n,ops)=>region(base+n,ops);
}
const BROKEN=wasm([[...LOCALS,...GUARD,0x0b]]); // returns nothing: V8 refuses it
const HINTS='metadata.code.branch_hint';

const memory=new WebAssembly.Memory({initial:64,maximum:65536,shared:true});
const env={env:{memory,table:new WebAssembly.Table({initial:1,element:'anyfunc'})}};
const instance=bytes=>new WebAssembly.Instance(new WebAssembly.Module(bytes),env).exports;
const run=({module,exportName})=>new WebAssembly.Instance(module,env).exports[exportName];
const CPU=65536n;
/** Result and memory effect of one real entry, from a fixed starting state. */
function effect(f,x){
  const page=new BigInt64Array(memory.buffer,Number(CPU),64);
  for(let i=0;i<64;i++)page[i]=BigInt(i*i+7);
  return [f(x,CPU,0n,0n),...page].join();
}
const sameCode=(a,b,label)=>{for(const x of [0n,1n,-5n,123456789n])assert.equal(effect(a,x),effect(b,x),label);};
/** V8 leaves the modules that are compiled during `fn` in Liftoff code. A large budget would not do: a million calls use it up. */
async function withoutTurboFan(fn){
  const flags=['wasm-dynamic-tiering','wasm-tier-up'];
  for(const flag of flags)v8.setFlagsFromString('--no-'+flag);
  try{return await fn();}finally{for(const flag of flags)v8.setFlagsFromString('--'+flag);}
}
/** Any module's sections, functions and bodies, read without the transformer's help. */
function walk(b){
  const u=()=>{let v=0,s=0,c;do{c=b[p++];v|=(c&127)<<s;s+=7;}while(c&128);return v>>>0;};
  const out={types:[],funcs:[],bodies:[],rest:[]};
  let p=8;
  while(p<b.length){
    const start=p,id=b[p++],end=u()+p;
    if(id===1){u();out.types=b.subarray(p,end);}
    else if(id===3)out.funcs=Array.from({length:u()},u);
    else if(id===10)for(let n=u();n>0;n--){const size=u();out.bodies.push(b.subarray(p,p+=size));}
    else out.rest.push(b.subarray(start,end));
    p=end;
  }
  return out;
}
const dummiesOf=bytes=>walk(bytes).bodies.filter(b=>b.length===2).length;
/** `raw` with n empty functions. They must be behind its own ones, and all else must be as it was. */
function colored(raw,n){
  const bytes=colorWasmModule(raw,n),[before,after]=[raw,bytes].map(walk),own=before.bodies.length;
  assert.deepEqual([after.funcs.length,after.bodies.length],[own+n,own+n]);
  assert.ok(after.bodies.slice(own).every(b=>b.length===2&&b[0]===0&&b[1]===0x0b));
  assert.deepEqual([after.bodies.slice(0,own),after.funcs.slice(0,own),after.rest],[before.bodies,before.funcs,before.rest]);
  assert.deepEqual(after.types.subarray(0,before.types.length),before.types);
  return bytes;
}

// ---- 1. wasm-coloring.mjs ------------------------------------------------------------------------
test('a region with one or three functions does the same after coloring, with calls and tail calls',()=>{
  for(const raw of [region(1),region(2,600),regionV2(3),regionV2(4,300)])for(const n of [1,2,3,33,63,64]){
    const bytes=colored(raw,n);
    assert.ok(WebAssembly.validate(bytes));
    for(const kind of ['imports','exports'])
      assert.deepEqual(WebAssembly.Module[kind](new WebAssembly.Module(bytes)),WebAssembly.Module[kind](new WebAssembly.Module(raw)));
    const {f}=instance(bytes);
    sameCode(instance(raw).f,f,`${n}`);
    assert.equal(f(99n,0n,1n,2n),0n);
  }
});
test('counts and sizes may need one more byte',()=>{
  for(const total of [2,63,64,127,128,200]){
    // The entry calls the last function; the others are there for their number.
    const last=[0,0x20,0,0x42,...sleb(total),0x7c,0x0b],raw=wasm([[0,...args,0x10,...uleb(total-1),0x0b],...range(1,total).map(()=>last)]);
    for(const n of [1,2,40,64]){
      const bytes=colored(raw,n);
      assert.ok(WebAssembly.validate(bytes),`${total}+${n}`);
      assert.equal(instance(bytes).f(5n,CPU,0n,0n),5n+BigInt(total));
    }
  }
});
test('start, exports, globals, tables and all eight kinds of element segments keep their functions',()=>{
  const I=[0x60,0,1,0x7f],V=[0x60,0,0],zero=[0x41,0,0x0b],fref=k=>[0xd2,k,0x0b];
  // Imported functions 0 and 1, own functions 2 to 9. Each own one returns 10 times its index, and 9 runs at start.
  const own=range(2,9).map(k=>[0,0x41,...sleb(k*10),0x0b]);
  const raw=Uint8Array.from([...HEAD,...section(1,vec([I,V])),
    ...section(2,vec([[...text('m'),...text('a'),0,0],[...text('m'),...text('b'),0,1]])),
    ...section(3,vec([...own.map(()=>[0]),[1]])),
    ...section(4,vec([[0x70,0,16],[0x40,0,0x70,0,2,...fref(8)]])), // table 1 is full of function 8
    ...section(6,vec([[0x70,0,...fref(5)],[0x7f,1,0x41,0,0x0b]])),
    ...section(7,vec([[...text('t'),1,0],[...text('u'),1,1],[...text('g'),3,0],[...text('ran'),3,1],[...text('one'),0,2],[...text('host'),0,0],
      [...text('fill'),0,8]])),
    ...section(8,[9]),
    ...section(9,vec([
      [0,...zero,2,2,0],                      // table 0 from 0 on: 2 and the import 0
      [1,0,1,3],                              // passive
      [2,0,0x41,2,0x0b,0,1,4],                // table 0 at 2
      [3,0,1,6],                              // declarative
      [4,0x41,3,0x0b,1,...fref(5)],           // the same with expressions
      [5,0x70,1,...fref(6)],
      [6,0,0x41,4,0x0b,0x70,2,...fref(7),0xd0,0x70,0x0b],
      [7,0x70,1,...fref(2)]])),
    ...section(12,[1]),
    ...code([...own.slice(0,6),
      [0,0x41,8,0x41,0,0x41,1,0xfc,12,1,0,0x41,9,0x41,0,0x41,1,0xfc,12,5,0,0x41,...sleb(80),0x0b], // table.init of 1 and 5
      [0,0x41,1,0x24,1,0x0b]]),
    ...section(11,vec([[1,2,0x10,2]]))]);
  const look=bytes=>{
    const e=new WebAssembly.Instance(new WebAssembly.Module(bytes),{m:{a:()=>7,b(){}}}).exports;
    const filled=e.fill();
    return [filled,e.ran.value,e.g.value(),e.one(),e.host(),...[0,1].map(i=>e.u.get(i)()),...range(0,16).map(i=>e.t.get(i)?.()??null)];
  };
  assert.deepEqual(look(raw).slice(0,15),[80,1,50,20,7,80,80,20,7,40,50,70,null,null,null]);
  for(const n of [1,5,64]){
    const bytes=colored(raw,n);
    assert.equal(walk(bytes).types.length,walk(raw).types.length,'() -> () is there already');
    assert.deepEqual(look(bytes),look(raw));
  }
});
test('what it need not know is copied, and what it cannot read comes back as the very same bytes',()=>{
  const raw=regionV2(9),same=(bytes,n=5)=>assert.equal(colorWasmModule(bytes,n),bytes);
  for(const extra of [custom('name',[0]),custom(HINTS,[1,0,1,4,1,1]),custom('producers',[1,2,3]),custom('compilationHints',[0])])
    colored(wasm([[...LOCALS,...GUARD,...work(1,2)]],extra),5);
  for(const ops of [[0x14,0],[0xfb,0],[0xfc,19],[0xfd,...uleb(300)],[0xfe,0x7f],[0xff]])colored(wasm([[0,...ops,0x0b]]),5); // not V8's either
  for(const n of [0,-1,65,1.5,NaN,null])same(raw,n);
  for(let n=0;n<raw.length;n++)same(raw.slice(0,n)); // cut off anywhere
  same(Uint8Array.from([0x4b,0x4a,0x52,0x32,...range(0,60)])); // a region descriptor
  const parts=(...list)=>Uint8Array.from([...HEAD,...list.flat()]);
  const types=section(1,vec([REGION_TYPE])),funcs=section(3,vec([[0]])),bodies=code([[0,0x20,0,0x0b]]);
  colored(parts(types,funcs,bodies),5);
  for(const list of [[types,bodies],[funcs,bodies],[types,funcs],[funcs,types,bodies],[types,funcs,bodies,bodies],[types,types,funcs,bodies]])same(parts(...list));
  // GC types (the second reads like a function type), a list of types that is longer or shorter than its section, a value type of two bytes, a (ref func)
  // whose second byte looks like a type, and so many types that the new one's index would need two bytes.
  for(const payload of [vec([[0x5e,0x7f,0]]),vec([[0x5f,1,0x7f,0]]),[2,...REGION_TYPE],[1,...REGION_TYPE,0],vec([[0x60,1,0x63,0x70,0]]),vec([[0x60,1,0x64,0]]),
    vec([[0x4e,1,...REGION_TYPE]]),vec(range(0,128).map(()=>REGION_TYPE))])same(parts(section(1,payload),funcs,bodies));
  same(parts(types,funcs,[10,0xff,0xff,0xff,0xff,0xff,1])); // no such size
});
/** Regions of real guest code: descriptors from the v27 kwemu test build, which the engine-v29 emitter turns into modules. */
function realRegions(caps){
  const emitter=createEmitter(new WebAssembly.Module(readFileSync(at('./jit-emitter-v29.wasm')))),seen=new Map();
  const mod=new WebAssembly.Module(readFileSync(at('./tmp/harness-v27/jit.wasm')));
  for(const argv of [['bench','1000','1','10'],['kbench','mem','1'],['kbench','fp','1'],['kbench','sha','1'],['kbench','interp','1'],['simdtest'],['atomictest']]){
    const bytes=(p,n)=>new Uint8Array(inst.exports.memory.buffer,Number(p),Number(n));
    const inst=new WebAssembly.Instance(mod,{env:{host_now_ns:()=>performance.now()*1e6,host_write(){}},unkernel:{kw_host_jit_free(){},kw_host_jit_caps:()=>caps,
      kw_host_jit_compile(p,n,slot,flags){if(flags&REGION){const b=bytes(p,n).slice();seen.set(Buffer.from(b).toString('latin1'),b);}return -1;}}});
    const line=new TextEncoder().encode(argv.join('\0')+'\0'),image=readFileSync(at(`./tmp/harness-v27/${argv[0]}.elf`));
    const dst=bytes(inst.exports.kwh_buf(BigInt(image.length+line.length)),image.length+line.length);
    dst.set(image);dst.set(line,image.length);
    inst.exports.kwh_run(BigInt(image.length),BigInt(line.length),1);
  }
  return [...seen.values()].map(d=>{new DataView(d.buffer).setUint32(4,emitter.stamp,true);return emitter.toModule(d);});
}
for(const [address,caps] of [['memory32',4095],['memory64',4093]])test(`every region that the engine-v29 emitter makes can be colored (${address})`,{skip:HARNESS},async()=>{
  const real=realRegions(caps),keys=await keysOf(real);
  let multi=0,hinted=0,valid=0;
  for(const [i,raw] of real.entries()){
    const bytes=colored(raw,dummiesFor(keys[i],64)),{bodies,rest}=walk(raw);
    // Node 24 lacks the wide arithmetic that a few regions use.
    if(WebAssembly.validate(raw)){valid++;assert.ok(WebAssembly.validate(bytes),`region ${i}`);}
    multi+=bodies.length>1;
    hinted+=rest.some(b=>Buffer.from(b).includes(HINTS));
  }
  assert.ok(real.length>5000&&valid>real.length*.98&&multi>20&&hinted>1000,JSON.stringify({n:real.length,valid,multi,hinted}));
  const start=performance.now();
  real.forEach((raw,i)=>colorWasmModule(raw,dummiesFor(keys[i],64)));
  console.log(`  ${real.length} regions (${multi} with several functions, ${hinted} with branch hints), ${valid} valid in this V8 before and after, ${((performance.now()-start)*1000/real.length).toFixed(1)} us each`);
});

// ---- The real jit-worker.mjs in a thread, as in test-v29-host.mjs --------------------------------
const scratch=mkdtempSync(join(tmpdir(),'v30-host-'));
const threads=[],channels=[];
const {MessageChannel}=globalThis;
globalThis.MessageChannel=function(){const c=new MessageChannel();channels.push(c);return c;};
after(()=>{
  for(const t of threads)void t.terminate();
  for(const c of channels){c.port1.close();c.port2.close();}
  rmSync(scratch,{recursive:true,force:true});
});
// What a worker and its test share. HANG: so many of the next compiles never end. LOST: so many of the next answers
// cannot be sent. CLOSED: closed files.
const HANG=0,LOST=1,CLOSED=2;
let next=null;
globalThis.Worker=class{
  constructor(){
    this.stat=new Int32Array(new SharedArrayBuffer(12));
    this.thread=new Thread(`const {parentPort,workerData}=require('node:worker_threads');
      const fs=require('node:fs'),{basename,join}=require('node:path');
      globalThis.self=globalThis;
      const {log}=console;
      console.log=line=>{if(!line.includes('Liftoff prewarm'))log(line);};
      const {stat,disk,lz4,url}=workerData,{compile}=WebAssembly,later=setTimeout,seen=[];
      const take=what=>Atomics.load(stat,what)>0&&Atomics.sub(stat,what,1);
      WebAssembly.compile=bytes=>{
        seen.push(bytes.slice());
        return take(${HANG})?new Promise(()=>{}):compile(bytes);
      };
      const {postMessage}=MessagePort.prototype;
      MessagePort.prototype.postMessage=function(data,...more){
        if(data?.t?.startsWith('compiled')&&take(${LOST}))throw Error('DataCloneError');
        return postMessage.call(this,data,...more);
      };
      globalThis.setTimeout=(fn,ms,...args)=>later(fn,ms===15000?150:ms,...args); // the limit for one compile
      const folder=path=>({
        async getDirectoryHandle(name){fs.mkdirSync(join(path,name),{recursive:true});return folder(join(path,name));},
        getFileHandle:async name=>({createSyncAccessHandle:async()=>{
          const fd=fs.openSync(join(path,name),fs.constants.O_RDWR|fs.constants.O_CREAT);
          return {getSize:()=>fs.fstatSync(fd).size,read:(b,{at})=>fs.readSync(fd,b,0,b.byteLength,at),
            write:(b,{at})=>fs.writeSync(fd,b,0,b.byteLength,at),truncate:n=>fs.ftruncateSync(fd,n),flush(){},
            close(){fs.closeSync(fd);Atomics.add(stat,${CLOSED},1);}};
        }}),
      });
      Object.defineProperty(globalThis,'navigator',{value:disk?{storage:{getDirectory:async()=>folder(disk)}}:{}});
      globalThis.fetch=async u=>({ok:basename(u.pathname)==='lz4',arrayBuffer:async()=>fs.readFileSync(lz4)});
      import(url).then(()=>parentPort.on('message',data=>{
        if(data==='seen')return parentPort.postMessage(seen.splice(0));
        self.onmessage({data});
      }));`,{eval:true,workerData:{stat:this.stat,lz4:fileURLToPath(at('./lz4.wasm')),url:at('./jit-worker.mjs').href,disk:next.disk}});
    threads.push(this.thread);
    next.worker=this;
  }
  postMessage(data,transfer){this.thread.postMessage(data,transfer);}
  terminate(){return this.thread.terminate();}
};
globalThis.LAB_JIT_V2=true;
let serial=0;
async function patchedHost(modulesUrl){
  process.env.LAB_ASYNC_JIT='1';
  const {adapter}=await import('./adapter.mjs');
  const loaders=[],path=fileURLToPath(at('./vendor/js/core/jit.ts'));
  adapter.setup({onLoad:(o,fn)=>loaders.push([o.filter,fn])});
  const {contents}=loaders.find(([filter])=>filter.test(path))[1]({path});
  const file=join(scratch,`jit${++serial}.ts`);
  assert.equal(contents.split('"../../../modules.mjs"').length,2);
  writeFileSync(file,contents.replace('"../../../modules.mjs"',JSON.stringify(modulesUrl)));
  return (await import(pathToFileURL(file))).JitHost;
}
const BASE=30000; // kwemu's slots start somewhere inside the kernel's table
const STUB=instance(region(9999,1)).f;
/** A vCPU with the patched JitHost on `mods`. */
async function hostOn(mods,url,id){
  const JitHost=await patchedHost(url),table=new WebAssembly.Table({initial:BASE+4096,element:'anyfunc'});
  for(let i=BASE;i<BASE+4096;i++)table.set(i,STUB);
  const jit=new JitHost({memory:()=>memory,memory64:()=>false,log:()=>{}});
  jit.attach({__indirect_function_table:table});
  return {id,jit,mods,get:slot=>table.get(BASE+slot),free:slot=>jit.free(BASE+slot),
    compile(bytes,slot,flags=1){
      const p=(1<<20)+id*65536;
      new Uint8Array(memory.buffer,p,bytes.length).set(bytes);
      return jit.compile(p,bytes.length,BASE+slot,flags);
    }};
}
/** The options are those that worker.mjs passes to beginModules. */
async function machine({disk=null,live,...opts}={}){
  const main=await import(`./modules.mjs?v30main${++serial}`),made=next={disk};
  main.beginModules(16<<20,true,true,false,{asyncJit:true,asyncMinBytes:8,jitWorkers:1,proactiveCluster:false,bootSuperWaitMs:4,postSuperWaitMs:0,
    live:{pack:'0',packN:16,stableMs:150,pretier:false,calls:12000,budgetMs:4,dedup:true,...live},opfsJit:!!disk,engineDigest:disk?'engine-a':'',...opts});
  const {worker}=made,{stat}=worker;
  const m={main,stats:()=>main.moduleStats(16),
    set:(what,value)=>Atomics.store(stat,what,value),get:what=>Atomics.load(stat,what),
    /** What the worker gave to V8 since the last call. It has then handled everything posted to it before. */
    seen(){return new Promise(resolve=>{worker.thread.once('message',resolve);worker.postMessage('seen');});},
    async settle(){main.notifyBootSettled();await m.seen();},
    async close(){worker.postMessage({t:'close'});await m.seen();await worker.terminate();},
    /** A CPU that speaks the jit-worker's protocol itself. */
    client(id){
      let init=null,slots=0;
      main.initWorker({postMessage:p=>{init=p;}},{cpu:id});
      const port=init.jitAsyncPorts[0],waiting=new Map(),stored=[];
      port.onmessage=({data})=>{
        if(data.t==='prewarm-batch'){if(!data.cluster)stored.push(...data.items);return;}
        for(const item of data.items??[data])waiting.get(item.gen)?.({module:data.module,...item,t:data.t});
      };
      return {id,stored,
        /** Request a region; resolves to the answer for this very request, with the time that took. */
        ask(bytes,{slot,...extra}={}){
          const gen=++slots+7,start=performance.now();
          port.postMessage({t:'compile',slot:slot??gen,gen,key:keyOf(bytes),bytes:bytes.slice(),...extra});
          return new Promise(resolve=>waiting.set(gen,answer=>resolve({...answer,ms:performance.now()-start})));
        }};
    },
    async cpu(id){
      let init=null;
      main.initWorker({postMessage:p=>{init=p;}},{cpu:id});
      const url=at(`./modules.mjs?v30cpu${++serial}`).href,mods=await import(url);
      mods.monitor(init.modules,id,init.jitPort,init.jitAsyncPorts);
      return hostOn(mods,url,id);
    }};
  return m;
}
/** A modules.mjs whose jit-worker is `port`: post({t, slot, gen, key, bytes}), and deliver() is what it answers. */
async function lone(port,{id=5,...state}={}){
  const {main}=await machine(),url=at(`./modules.mjs?v30lone${++serial}`).href,mods=await import(url);
  mods.monitor({...main.shared,...state},id,null,port);
  return {mods,url,stats:()=>main.moduleStats(16)};
}
/** The keys that modules.mjs gives these bytes, as it sends them. */
async function keysOf(list){
  const sent=[],{mods}=await lone({postMessage:d=>sent.push(d.key)},{id:12,bgBootSkip:true}); // no limit to what is in flight
  mods.attachAsyncInstaller(()=>true);
  for(const [i,bytes] of list.entries())assert.equal(mods.compileOrDefer(bytes,false,i,1,0),null);
  return sent;
}
const known=new Map();
const keyOf=bytes=>{ // for requests that a test makes itself: any key with the shape of a real one
  const id=Buffer.from(bytes).toString('latin1');
  if(!known.has(id))known.set(id,BigInt(Math.floor(Math.random()*2**48))*65536n+BigInt(known.size%4096)*16n);
  return known.get(id);
};

// ---- 2. LAB_MODULE_COLORING ----------------------------------------------------------------------
const NEW=['coloredModules','coloredDummiesTotal','colorSkipped','tfUiWaited','tfUiPromoted','tfUiCapped','tfUiWaitMs','bgBootDeferred'];
const counted=(m,names=NEW)=>{const s=m.stats();return names.map(name=>s[name]);};
test('the new counters have room before the slot table, and all are reported',async()=>{
  assert.ok(jitCounters.length*4<=liveHeader&&NEW.every(name=>jitCounters.includes(name)));
  assert.deepEqual(counted(await machine()),NEW.map(()=>0));
});
test('the count comes from the key alone, and each jit-worker gets all from 1 to mod equally often',async()=>{
  // Two CPUs, other slots and generations: the same key, and so the same count.
  const list=range(0,8192).map(n=>region(500000+n,3)),keys=await keysOf(list);
  assert.deepEqual(await keysOf(list.slice(0,600).reverse()),keys.slice(0,600).reverse());
  assert.ok(keys.every(key=>(key&15n)===0n));
  assert.equal(dummiesFor(-16n,64),dummiesFor((1n<<64n)-16n,64),'as signed or unsigned');
  // Keys of modules.mjs, and ones that differ in few bits only.
  for(const [what,all] of [['fingerprints',keys],['counted up',range(0,8192).map(i=>BigInt(i)<<4n)],['high bits',range(0,8192).map(i=>BigInt(i)<<50n|BigInt(i%4)<<4n)]])
    for(let worker=0n;worker<4n;worker++){
      const own=all.filter(key=>(key>>4n&3n)===worker);
      assert.ok(own.every(key=>dummiesFor(key,1)===1));
      for(const mod of [2,3,4,7,15,16,31,32,47,48,63,64]){
        const seen=new Array(mod).fill(0),each=own.length/mod;
        for(const key of own)seen[dummiesFor(key,mod)-1]++;
        assert.equal(seen.length,mod,'none is outside');
        const chi=seen.reduce((sum,n)=>sum+(n-each)**2/each,0),w=2/9/(mod-1);
        const sigmas=(Math.cbrt(chi/(mod-1))-1+w)/Math.sqrt(w); // Wilson-Hilferty: chi-square as a normal deviate
        assert.ok(own.length>1800&&sigmas<4,`${what}, worker ${worker}, mod ${mod}: chi-square ${chi.toFixed(1)}`);
      }
    }
});
test('off: V8 gets the bytes that kwemu made',async()=>{
  const own=numbers(),m=await machine(),a=m.client(5);
  await m.settle();
  await a.ask(own(1));
  assert.deepEqual(await m.seen(),[own(1)]);
  assert.equal(m.main.shared.colorMod,0);
});
test('on: V8 gets the colored bytes, and caches and answers keep the original ones',async()=>{
  const own=numbers(),m=await machine({moduleColoring:true,moduleColorMod:63}),[a,b]=[5,6].map(m.client);
  await m.settle();
  const first=await a.ask(own(1)),n=dummiesFor(keyOf(own(1)),63);
  const second=await b.ask(own(1),{slot:900});
  assert.deepEqual((await m.seen()).map(dummiesOf),[n],'one compile for both CPUs');
  assert.deepEqual([first.cached,second.cached,first.id===second.id],[false,true,true]);
  for(const answer of [first,second]){
    assert.deepEqual(answer.bytes,own(1));
    sameCode(instance(own(1)).f,run(answer));
  }
  assert.deepEqual(counted(m).slice(0,3),[1,n,0]);
  // A module it cannot read is compiled as it is.
  const odd=Uint8Array.from([...HEAD,...section(1,vec([REGION_TYPE,[0x5e,0x7f,0]])),...own(8).subarray(8+2+1+REGION_TYPE.length)]); // a GC type
  sameCode(instance(odd).f,run(await a.ask(odd)));
  assert.deepEqual(await m.seen(),[odd]);
  assert.deepEqual(counted(m).slice(0,3),[1,n,1]);
});
test('on: super-modules are colored by their first region, up to LAB_MODULE_COLOR_MAX_MERGE regions',async()=>{
  for(const [most,sizes] of [[undefined,[3,6]],[2,[3]],[0,[2]]])for(const size of sizes){
    const own=numbers(),m=await machine({moduleColoring:true,moduleColorMod:63,moduleColorMaxMerge:most}),a=m.client(5);
    const answers=await Promise.all(range(0,size).map(n=>a.ask(own(n)))); // in boot, requests are merged
    answers.forEach((answer,n)=>sameCode(instance(own(n)).f,run(answer)));
    const [bytes,...more]=await m.seen(),colored=size<=(most??4);
    assert.equal(more.length,0);
    assert.equal(answers[0].t,'compiled-super');
    const plain=walk(bytes).bodies.length-(colored?dummiesFor(keyOf(own(0)),63):0);
    assert.equal(plain,size);
    assert.equal(m.stats().coloredModules,colored?1:0);
  }
});
test('on: OPFS keeps the original bytes, and what it stored is colored when it is loaded',async()=>{
  const own=numbers(),disk=mkdtempSync(join(scratch,'opfs-')),opts={disk,moduleColoring:true,moduleColorMod:63};
  const m=await machine(opts),a=m.client(5);
  await until('OPFS',()=>m.get(CLOSED)>0);
  await m.settle();
  for(const n of [0,1])await a.ask(own(n));
  await m.close();
  const b=readFileSync(join(disk,'tabphone-v10-jit-cache','ui-cache-s0.bin')),stored=[];
  for(let p=0;p<b.length;p+=28+b.readUInt32LE(p+20)){
    const data=b.subarray(p+28,p+28+b.readUInt32LE(p+20));
    stored.push(b.readUInt32LE(p+16)?lz4Decompress(data,b.readUInt32LE(p+12)):data);
  }
  assert.deepEqual(stored.map(d=>Buffer.from(d).toString('hex')),[0,1].map(n=>Buffer.from(own(n)).toString('hex')));
  // The next start, and one without the flag on the same files.
  for(const [flags,colored] of [[opts,1],[{disk},0]]){
    const again=await machine(flags),c=again.client(5);
    await until('stored regions',()=>c.stored.length===2);
    c.stored.forEach((item,n)=>{assert.deepEqual(item.bytes,own(n));sameCode(instance(own(n)).f,run(item));});
    const bytes=(await again.seen()).at(-1); // the first one is lz4.wasm
    assert.equal(walk(bytes).bodies.length,2+colored*dummiesFor(keyOf(own(0)),63));
    assert.equal(again.stats().coloredModules,colored);
    await again.close();
  }
});
test('on: compiles on the vCPU itself are colored as well, and its cache is not',async()=>{
  const own=numbers(),given=[],{Module}=WebAssembly;
  const {main}=await machine({moduleColoring:true,moduleColorMod:63});
  const url=at(`./modules.mjs?v30sync${++serial}`).href,mods=await import(url);
  mods.monitor(main.shared,5,null,null); // without a jit-worker
  WebAssembly.Module=class extends Module{constructor(bytes){super(bytes);given.push(bytes);}};
  try{
    for(const [i,compile] of [b=>mods.compile(b),b=>mods.compileOrDefer(b,false,3,1)].entries()){
      const module=compile(own(i));
      sameCode(instance(own(i)).f,new WebAssembly.Instance(module,env).exports.f);
      assert.equal(compile(own(i)),module,'found under the original bytes');
    }
  }finally{WebAssembly.Module=Module;}
  const colored=given.filter(dummiesOf),keys=await keysOf([own(0),own(1)]);
  assert.deepEqual(colored.map(dummiesOf),keys.map(key=>dummiesFor(key,63)));
  assert.equal(main.moduleStats(16).coloredModules,2);
});
test('LAB_MODULE_COLOR_UI_ONLY: what only CPUs 12 to 15 ask for stays as it is',async()=>{
  const own=numbers(),flags={moduleColoring:true,moduleColorMod:63,moduleColorUiOnly:true,bootSuperWaitMs:200},n=i=>dummiesFor(keyOf(own(i)),63);
  const m=await machine(flags),a=m.client(5),daemon=m.client(12);
  const boot=async(...list)=>{await Promise.all(list);return (await m.seen()).map(dummiesOf);};
  // In boot, regions share a module. One region that another CPU wants is enough.
  assert.deepEqual(await boot(daemon.ask(own(0)),daemon.ask(own(1))),[0]);
  assert.deepEqual(await boot(a.ask(own(2)),a.ask(own(3))),[n(2)]);
  const one=m.client(1);
  for(const [i,[first,second]] of [[4,[daemon,one]],[6,[one,daemon]]]){
    const [count,...more]=await boot(first.ask(own(i)),second.ask(own(i+1)));
    assert.ok([n(i),n(i+1)].includes(count)&&!more.length,`${count}`);
  }
  await m.settle();
  await m.seen();
  const cpus=range(0,16).map(id=>m.client(id));
  for(const [id,cpu] of cpus.entries()){
    const answer=await cpu.ask(own(10+id));
    sameCode(instance(own(10+id)).f,run(answer));
    assert.deepEqual((await m.seen()).map(dummiesOf),[id<12?n(10+id):0],`CPU ${id}`);
  }
  assert.deepEqual([m.stats().coloredModules,m.stats().colorSkipped],[3+12,0]);
  // Without the flag, all are.
  const every=await machine({...flags,moduleColorUiOnly:false});
  await every.settle();
  await every.client(12).ask(own(40));
  assert.deepEqual((await every.seen()).map(dummiesOf),[n(40)]);
});
test('LAB_MODULE_COLOR_UI_ONLY: OPFS knows who asked for a region, and a vCPU who it is',async()=>{
  const flags={moduleColoring:true,moduleColorMod:63,moduleColorUiOnly:true};
  for(const each of [1,2]){ // regions of each CPU: alone, and merged
    const own=numbers(),disk=mkdtempSync(join(scratch,'opfs-')),m=await machine({disk}),cpus=[5,12],list=cpus.map(m.client);
    await until('OPFS',()=>m.get(CLOSED)>0);
    await m.settle();
    for(const [i,cpu] of list.entries())for(let n=0;n<each;n++)await cpu.ask(own(10*i+n),{hot:true}); // a daemon's are not stored without
    await m.close();
    const again=await machine({disk,...flags}),both=cpus.map(again.client);
    await until('stored regions',()=>both.every(cpu=>cpu.stored.length===each));
    both.forEach((cpu,i)=>cpu.stored.forEach((item,n)=>sameCode(instance(own(10*i+n)).f,run(item))));
    assert.deepEqual((await again.seen()).slice(1).map(dummiesOf),[dummiesFor(keyOf(own(0)),63),0],`${each}`); // the first one is lz4.wasm
    await again.close();
  }
  const own=numbers();
  const {main}=await machine(flags),given=[],{Module}=WebAssembly;
  WebAssembly.Module=class extends Module{constructor(bytes){super(bytes);given.push(dummiesOf(bytes));}};
  try{
    for(const id of [11,12]){
      const mods=await import(at(`./modules.mjs?v30ui${++serial}`).href);
      mods.monitor(main.shared,id,null,null);
      mods.compile(own(3*id));
      mods.compileOrDefer(own(3*id+1),false,3,1);
    }
  }finally{WebAssembly.Module=Module;}
  const keys=await keysOf([own(33),own(34)]);
  assert.deepEqual(given,[...keys.map(key=>dummiesFor(key,63)),0,0]);
});
test('lookupUs ends before the request is sent, as in v29',async()=>{
  const own=numbers(),sent=[],port={postMessage(data){const end=performance.now()+20;while(performance.now()<end);sent.push(data);}};
  const {mods,stats}=await lone(port);
  mods.attachAsyncInstaller(()=>true);
  mods.compileOrDefer(own(0),false,1,1); // warms up
  const before=stats();
  for(const n of range(1,11))assert.equal(mods.compileOrDefer(own(n),false,n,1),null);
  const {lookupUs,asyncQueued}=stats();
  assert.deepEqual([sent.length,asyncQueued-before.asyncQueued],[11,10]);
  assert.ok(lookupUs>=before.lookupUs&&lookupUs-before.lookupUs<100000,`${lookupUs-before.lookupUs} us for 200 ms in postMessage`);
});
test('on: visits to regions in modules of their own get faster',async t=>{
  // Liftoff code, with the budget checks that it has in a browser.
  v8.setFlagsFromString('--wasm-tiering-budget=2147483647');
  t.after(()=>v8.setFlagsFromString('--wasm-tiering-budget=13000000'));
  // table[first + --i](0, 0, 0, 0) for all n regions, `rounds` times
  const DRIVE=[1,1,0x7f,0x03,0x40,0x20,2,0x21,3,0x03,0x40,0x42,0,0x42,1,0x42,0,0x42,0,0x20,3,0x41,1,0x6b,0x22,3,0x20,1,0x6a,0x11,0,0,0x1a,
    0x20,3,0x0d,0,0x0b,0x20,0,0x41,1,0x6b,0x22,0,0x0d,0,0x0b,0x0b];
  const driver=new WebAssembly.Module(Uint8Array.from([...HEAD,...section(1,vec([REGION_TYPE,[0x60,3,0x7f,0x7f,0x7f,0]])),
    ...section(2,vec([TABLE_IMPORT])),...section(3,vec([[1]])),...section(7,vec([[...text('d'),0,0]])),...code([DRIVE])]));
  const small=n=>wasm([[0,...range(0,6).flatMap(j=>[0x20,0,0x42,...sleb(n*131+j),0x85,0x21,0]),0x20,0,0x0b]]);
  const N=512,rounds=100,keep=[];
  let salt=1<<20;
  const visitor=async color=>{
    const table=new WebAssembly.Table({initial:N,element:'anyfunc'}),list=range(0,N).map(()=>small(salt++)),keys=await keysOf(list);
    list.forEach((raw,i)=>{const e=new WebAssembly.Instance(new WebAssembly.Module(color(raw,keys[i])),{env:{memory,table}}).exports;keep.push(e);table.set(i,e.f);});
    const {d}=new WebAssembly.Instance(driver,{env:{table}}).exports;
    d(3,0,N);
    return ()=>{const start=performance.now();d(rounds,0,N);return (performance.now()-start)*1e6/(rounds*N);};
  };
  const modes={plain:b=>b,'one color':b=>colorWasmModule(b,33),'mod 64':(b,key)=>colorWasmModule(b,dummiesFor(key,64)),'mod 63':(b,key)=>colorWasmModule(b,dummiesFor(key,63))};
  const names=Object.keys(modes),visit=[],ns=names.map(()=>[]);
  for(const name of names)visit.push(await visitor(modes[name]));
  for(let i=0;i<41;i++)visit.forEach((f,k)=>ns[k].push(f())); // by turns, so that all meet the same load
  const [plain,one,...all]=ns.map(median);
  console.log(`  ${N} modules, ns per visit: `+names.map((name,k)=>`${name} ${median(ns[k]).toFixed(1)} (${(plain/median(ns[k])).toFixed(2)}x)`).join(', '));
  if(process.arch!=='arm64')return; // other CPUs have other caches and jump tables
  for(const many of all)assert.ok(plain>many*1.3&&one>many*1.3,'different offsets help, and not the functions as such');
});

// ---- 3. Instant Boot's bell ----------------------------------------------------------------------
const source=readFileSync(at('./worker.mjs'),'utf8');
/** worker.mjs restores a saved session with stand-ins for the SDK, the GPU and the disks, on a clock that the test moves. */
async function restored(flags={}){
  const events=[],parks=[],timers=new Map(),self={addEventListener(){}},file={size:4096,slice:()=>Uint8Array.of(0x53,0xef).buffer};
  let now=0,ids=0;
  const gpu={gpu:{lost:new Promise(()=>{}),addEventListener(){}},link:{},displayWaits:new Map(),inputStats:{}};
  const asset=new Uint8Array(4),cache=async()=>({flush(){}}),push=()=>{};
  push.idle=()=>true;
  const sandbox={performance:{now:()=>now},self,TextDecoder,FileReaderSync:class{readAsArrayBuffer(b){return b;}},
    setTimeout:(fn,ms)=>{timers.set(++ids,{fn,at:now+ms});return ids;},clearTimeout:id=>timers.delete(id),setInterval(){},
    postMessage:e=>events.push(structuredClone(e)),selectHostProfile,checkGuestVm,
    LAB_TIMELINE:false,LAB_CPUS:16,LAB_SYSTEM_MIB:3840,LAB_IO_POOL:false,LAB_TELEMETRY:false,LAB_ADAPTIVE_IO:false,LAB_READ_AHEAD:false,
    LAB_ROWS:false,LAB_GPU_RESIDENT:true,LAB_BATCH:true,LAB_MODULE_KIB:0,LAB_SHARE:false,LAB_WORDS:false,LAB_PHASE:false,
    LAB_OPFS_JIT:true,LAB_POOL:false,LAB_OPFS_SHADERS:true,LAB_OPFS_PIPELINES:true,LAB_RELAY:false,LAB_KW_COUNTERS:false,
    LAB_PROFILE:false,LAB_ACTIVITY:false,LAB_SMP_BUILD:true,LAB_ASYNC:false,LAB_INSTANT_REENTER:true,
    LocalDisks:class{transfer(){}},setupMetalDisk:async()=>gpu,astcDecoder(){},gpuAstcDecoder(){},prewarmYCbCr(){},
    openOpfsShaderCache:cache,openOpfsPipelineCache:cache,setShaderCache(){},setPipelineCache(){},hashBytes:()=>'',
    moduleState:{},isTouchActive:()=>false,beginModules(...list){sandbox.opts=list[4];},jitModules:{},ipaScript:'',
    createInstaller:()=>({busy:false}),block(){},
    createKernel:async()=>({memoryMiB:3840,stats:()=>({cpus:16}),exited:new Promise(()=>{}),kernel:{holdForCommit(){}},
      async snapshot(o){parks.push(o);now+=5;if(flags.busy)throw Error('device busy');}}),
    loadOpfsCheckpoint:async()=>({cpus:16,memoryMiB:3840,diskStates:[{},{},{}],snapshot:{}}),
    async connect(current,device,emit,ready){device.display={};ready(push);},closeCheckpointPool(){},...flags};
  vm.runInNewContext(source.slice(source.indexOf('const reader=')),sandbox);
  await sandbox.start({files:[null,file,file],system:true,backend:'unkernel',rounds:1,resumeSaved:true,
    binaries:{ikernel:asset,probe:asset,kwbox:asset,kernel:asset}});
  assert.deepEqual(events.filter(e=>e.type==='error'),[]);
  return {parks,opts:sandbox.opts,
    /** What the page shows of the re-entry, before and after the time at which it happens. */
    path:()=>{const {reenterPath,reenterMs}=events.findLast(e=>e.type==='vm').value;return [reenterPath,reenterMs];},
    said:()=>events.filter(e=>e.type==='tty'&&e.value.includes('Re-entry')).map(e=>e.value.trim()),
    async advance(ms){
      now+=ms;
      for(const [id,t] of [...timers])if(t.at<=now){timers.delete(id);t.fn();}
      await sleep(0);
    }};
}
test('every engine since v27 re-enters through the bell, and says so',async()=>{
  for(const LAB_ENGINE of ['v27','v27stats','v28','v29','v29dev','v29stats','v30','v30dev','v30stats']){
    let bells=0;
    const r=await restored({LAB_ENGINE,jitModules:{ringInstantReenter(){bells++;return true;}}});
    assert.deepEqual(r.path(),['none',0]);
    await r.advance(3000);
    assert.deepEqual([bells,r.parks.length,...r.path()],[1,0,'doorbell',0],LAB_ENGINE);
    assert.match(r.said()[0],/Re-entry doorbell in 0\.0 ms$/);
  }
});
test('an older engine, no bell, or a bell that cannot ring: the guest is parked in place',async()=>{
  const bell={ringInstantReenter:()=>true};
  for(const flags of [{LAB_ENGINE:'v26',jitModules:bell},{LAB_ENGINE:'v9stats',jitModules:bell},{LAB_ENGINE:'stock',jitModules:bell},{jitModules:bell},
    {LAB_ENGINE:'v30',jitModules:{}},{LAB_ENGINE:'v30',jitModules:{ringInstantReenter:()=>false}}]){
    const r=await restored(flags);
    await r.advance(3000);
    assert.deepEqual([r.parks.length,...r.path()],[1,'park',5],flags.LAB_ENGINE);
  }
  const refused=await restored({LAB_ENGINE:'v26',busy:true});
  await refused.advance(3000);
  assert.deepEqual([...refused.path(),refused.said().length],['none',5,1]);
  const off=await restored({LAB_ENGINE:'v30',jitModules:bell,LAB_INSTANT_REENTER:false});
  await off.advance(60000);
  assert.deepEqual([off.parks.length,...off.path(),...off.said()],[0,'none',0]);
});

// ---- 4. LAB_TF_UI_WAIT ---------------------------------------------------------------------------
const UI=['tfUiWaited','tfUiPromoted','tfUiCapped'];
test('off: no CPU waits, and nothing is called',async()=>{
  const own=numbers(),m=await machine(),a=m.client(5);
  await m.settle();
  const code=(await Promise.all(range(0,8).map(n=>a.ask(own(n))))).map(run);
  assert.ok(!code.some(isTurboFan));
  assert.deepEqual([...counted(m,UI),m.stats().turbofanPretierMs],[0,0,0,0]);
});
test('on: a UI CPU gets TurboFan code after boot. Others, and the boot, wait for nothing',async()=>{
  const own=numbers(),m=await machine({tfUiWait:true,tfUiCapMs:2000,tfUiCalls:60000}),[main,a,b,daemon]=[0,5,11,12].map(m.client);
  const boot=await a.ask(own(1));
  assert.deepEqual([isTurboFan(run(boot)),...counted(m,UI)],[false,0,0,0],'boot');
  await m.settle();
  for(const cpu of [main,daemon])assert.ok(!isTurboFan(run(await cpu.ask(own(10+cpu.id)))));
  assert.deepEqual([...counted(m,UI),m.stats().turbofanPretierMs],[0,0,0,0],'CPUs 0 and 12');
  for(const [i,cpu] of [a,b,a,b].entries()){
    const answer=await cpu.ask(own(20+i,150));
    assert.ok(isTurboFan(run(answer))&&answer.tfReady,`region ${i}`);
    sameCode(instance(own(20+i,150)).f,run(answer));
  }
  assert.deepEqual(counted(m,UI),[4,4,0]);
  assert.ok(m.stats().tfUiWaitMs>0);
  assert.equal(m.stats().tfHeld,0,'LAB_TF_BEFORE_INSTALL has counters of its own');
  // Code that is there already is not waited for.
  assert.ok((await a.ask(own(22))).cached);
  assert.equal(m.stats().tfUiWaited,4);
});
test('on: the wait ends after LAB_TF_UI_CAP_MS or LAB_TF_UI_CALLS',()=>withoutTurboFan(async()=>{
  const one=async opts=>{
    const own=numbers(),m=await machine({tfUiWait:true,...opts}),a=m.client(5),ms=[];
    await m.settle();
    for(const n of range(0,7)){
      const answer=await a.ask(own(n));
      assert.ok(answer.t==='compiled'&&!answer.tfReady);
      ms.push(answer.ms);
    }
    return {ms,stats:m.stats()};
  };
  const cap=await one({tfUiCapMs:150,tfUiCalls:1e9});
  assert.ok(Math.min(...cap.ms)>=149&&median(cap.ms)<450,cap.ms.join());
  assert.deepEqual(UI.map(name=>cap.stats[name]),[7,0,7]);
  const calls=await one({tfUiCapMs:5000,tfUiCalls:200});
  assert.ok(median(calls.ms)<1000,calls.ms.join());
  assert.deepEqual(UI.map(name=>calls.stats[name]),[7,0,0]);
  // With the defaults seven regions cost less than a cap of calls each, however busy the machine is.
  const usual=await one({});
  assert.ok(usual.stats.turbofanPretierMs<7*20,`${usual.stats.turbofanPretierMs} ms`);
}));
test('on: a burst of regions leaves the worker free for others after each LAB_TF_UI_SLICE_MS',()=>withoutTurboFan(async()=>{
  const cap=1500,own=numbers(),m=await machine({tfUiWait:true,tfUiCapMs:cap,tfUiCalls:1e9,tfUiSliceMs:4}),a=m.client(5),daemon=m.client(13);
  await m.settle();
  const answers=Promise.all(range(0,40).map(n=>a.ask(own(n,300)))),ms=[];
  await until('the first calls',()=>m.stats().turbofanPretierMs>0);
  for(let n=0;n<5;n++)ms.push((await daemon.ask(own(100+n))).ms);
  assert.equal(m.stats().tfUiWaited,0,'all of that while the UI CPU waited');
  assert.ok(median(ms)<cap/5,ms.join());
  const waited=(await answers).map(answer=>answer.ms);
  assert.ok(Math.min(...waited)>=cap-1&&median(waited)<cap*2,waited.join());
  assert.deepEqual(counted(m,UI),[40,0,40],'no Liftoff code is taken for TurboFan code');
  assert.ok(m.stats().turbofanPretierMs<cap*1.3,`${m.stats().turbofanPretierMs} ms of calls: the cap holds for all 40 together`);
  await sleep(100);
  const before=m.stats().turbofanPretierMs;
  await sleep(100);
  assert.equal(m.stats().turbofanPretierMs,before,'nothing goes on after the wait');
  console.log(`  compiles for another CPU meanwhile: ${median(ms).toFixed(1)} ms`);
}));

// ---- 5. LAB_BG_BOOT_SKIP_COMPILE -----------------------------------------------------------------
const pending=async promise=>await Promise.race([promise,sleep(60).then(()=>'waits')])==='waits';
test('off: background CPUs compile during the boot',async()=>{
  const own=numbers(),m=await machine(),daemon=m.client(12);
  assert.equal((await daemon.ask(own(1))).t,'compiled');
  assert.equal(m.stats().bgBootDeferred,0);
});
test('on: requests of CPUs 12 to 15 wait until boot has settled, and then none does',async()=>{
  const own=numbers(),m=await machine({bgBootSkipCompile:true}),cpus=range(0,16).filter(id=>id!==1).map(m.client);
  const answers=cpus.map(cpu=>cpu.ask(own(cpu.id)));
  for(const [i,cpu] of cpus.entries()){
    if(cpu.id<12)assert.ok((await answers[i]).module,`CPU ${cpu.id}`);
    else assert.ok(await pending(answers[i]),`CPU ${cpu.id}`);
  }
  assert.equal(m.stats().bgBootDeferred,4);
  // What another CPU had compiled costs nothing, so it is not held back.
  const daemon=cpus.at(-1);
  assert.ok((await daemon.ask(own(5))).cached);
  // The slot is used for something else meanwhile: the older request is over.
  const old=daemon.ask(own(50),{slot:77}),now=daemon.ask(own(51),{slot:77});
  assert.equal((await old).t,'compile-error');
  assert.ok(await pending(now));
  await m.settle();
  for(const answer of [...answers.slice(-4),now])assert.ok((await answer).module);
  sameCode(instance(own(51)).f,run(await now));
  const {bgBootDeferred}=m.stats();
  assert.ok((await daemon.ask(own(60))).module);
  assert.deepEqual([bgBootDeferred,m.stats().bgBootDeferred],[6,6]);
});
test('on: however many of its blocks wait, a background CPU compiles none itself, and gets all in the end',{skip:SDK},async()=>{
  const own=numbers(),m=await machine({bgBootSkipCompile:true}),a=await m.cpu(12),slots=range(0,300);
  for(const slot of slots)assert.ok(a.compile(own(slot,4),slot)>=0,'a refusal would be for good');
  await until('the requests',()=>m.stats().bgBootDeferred===300);
  assert.ok(slots.every(slot=>a.get(slot)===STUB));
  assert.deepEqual([m.stats().compileUs,a.jit.stats.failed],[0,0]);
  await m.settle();
  await until('the code',()=>slots.every(slot=>a.get(slot)!==STUB));
  for(const slot of [0,150,299])sameCode(instance(own(slot,4)).f,a.get(slot));
  assert.equal(a.jit.stats.failed,0);
});

// ---- 6. Compiles that are lost -------------------------------------------------------------------
test('an answer that cannot be sent and a compile that never ends are refused, without any flag',async()=>{
  const own=numbers(),m=await machine(),a=m.client(5);
  m.set(LOST,1);
  const lost=await a.ask(own(1),{slot:31});
  assert.deepEqual([lost.t,lost.slot,lost.gen],['compile-error',31,8]);
  m.set(LOST,1); // one message for three regions
  assert.deepEqual((await Promise.all([2,3,4].map(n=>a.ask(own(n))))).map(r=>r.t),range(0,3).map(()=>'compile-error'));
  await m.settle();
  m.set(HANG,1);
  const hung=await a.ask(own(5),{slot:32});
  assert.deepEqual([hung.t,hung.slot,hung.ms>=149],['compile-error',32,true]);
  for(const n of range(1,6))sameCode(instance(own(n)).f,run(await a.ask(own(n))));
});
test('a super-module that never ends is compiled again region by region',async()=>{
  const own=numbers(),m=await machine(),a=m.client(5);
  m.set(HANG,1);
  const answers=await Promise.all([1,2,3].map(n=>a.ask(own(n))));
  answers.forEach((answer,i)=>{assert.equal(answer.t,'compiled');sameCode(instance(own(i+1)).f,run(answer));});
});
/** A JitHost whose jit-worker the test plays. Its slot 1 runs region 0, which `grow` is to replace. */
async function parent(own){
  const sent=[],port={postMessage(data){if(this.broken)throw Error('DataCloneError');sent.push(data);}};
  const {mods,url,stats}=await lone(port),cpu=await hostOn(mods,url,5),{jit}=cpu;
  const answer=(data,more)=>port.onmessage({data:{...data,t:'compiled',module:new WebAssembly.Module(data.bytes),...more}});
  cpu.compile(own(0),1);
  answer(sent.at(-1));
  const old=cpu.get(1);
  assert.notEqual(old,STUB);
  return {port,cpu,jit,old,answer,stats,
    grow(n,slot=1){cpu.compile(own(n),slot,1|2);return sent.at(-1);},
    /** The parent runs on, and the slot can still grow. */
    check(failed){
      assert.deepEqual([cpu.get(1)===old,jit.stats.failed],[true,failed]);
      answer(this.grow(9));
      sameCode(instance(own(9)).f,cpu.get(1));
      cpu.free(1);
      assert.equal(cpu.get(1),STUB);
    }};
}
test('whatever happens to its new code, a slot goes on with what it had, and can grow later',{skip:SDK},async()=>{
  const own=numbers(),needy=Uint8Array.from([...HEAD,...section(1,vec([[0x60,0,0]])),...section(2,vec([[...text('no'),...text('no'),0,0]]))]);
  const cases={
    refused:(p,job)=>p.port.onmessage({data:{t:'compile-error',slot:job.slot,gen:job.gen}}),
    'a module that did not survive':(p,job)=>p.answer(job,{module:{}}),
    'a super-module that did not':(p,job)=>p.port.onmessage({data:{t:'compiled-super',module:null,items:[job]}}),
    'no such export':(p,job)=>p.answer(job,{exportName:'g'}),
    'a module that cannot be instantiated':(p,job)=>p.answer(job,{module:new WebAssembly.Module(needy)}),
    'an answer that cannot be read':p=>p.port.onmessageerror(),
  };
  for(const [what,happen] of Object.entries(cases)){
    const p=await parent(own),job=p.grow(1);
    happen(p,job);
    assert.equal(p.cpu.get(1),p.old,what);
    p.answer(job); // too late
    p.check(1);
  }
});
test('an unreadable answer ends the wait of every slot',{skip:SDK},async()=>{
  const own=numbers(),p=await parent(own);
  for(const slot of [1,2,3])p.grow(slot,slot);
  p.port.onmessageerror();
  assert.equal(p.jit.stats.failed,3);
  p.check(3);
});
test('a request that cannot be sent is compiled on the vCPU, and nothing stays in flight',{skip:SDK},async()=>{
  const own=numbers(),p=await parent(own),queued=p.stats().asyncQueued;
  p.port.broken=true;
  for(const n of range(1,200)){
    p.grow(n,n);
    sameCode(instance(own(n)).f,p.cpu.get(n));
  }
  p.port.broken=false;
  assert.deepEqual([p.jit.stats.failed,p.stats().asyncQueued],[0,queued]);
  p.answer(p.grow(500,500)); // were 128 still in flight, this would not be sent
  assert.equal(p.stats().asyncQueued,queued+1);
  sameCode(instance(own(500)).f,p.cpu.get(500));
});

// ---- 7. server.mjs and the way of each flag to the jit-worker ------------------------------------
const server=readFileSync(at('./server.mjs'),'utf8');
/** The value that server.mjs defines for a flag, with these environment variables. */
function defined(name,vars={}){
  const lines=server.split('\n').filter(line=>line.trim().startsWith(name+':'));
  assert.equal(lines.length,1,name);
  return new Function('process',`return ${lines[0].trim().slice(name.length+1).replace(/,$/,'')}`)({env:vars});
}
const FLAGS=['LAB_MODULE_COLORING','LAB_TF_UI_WAIT','LAB_BG_BOOT_SKIP_COMPILE','LAB_MODULE_COLOR_UI_ONLY'];
const NUMBERS={LAB_MODULE_COLOR_MOD:64,LAB_MODULE_COLOR_MAX_MERGE:4,LAB_TF_UI_CAP_MS:20,LAB_TF_UI_CALLS:3000,LAB_TF_UI_SLICE_MS:4};
test('server.mjs leaves every flag off, and turns each one on by itself',()=>{
  for(const name of FLAGS)assert.deepEqual([{},{[name]:'0'},{[name]:'1'}].map(vars=>defined(name,vars)),['false','false','true'],name);
  for(const [name,value] of Object.entries(NUMBERS))assert.deepEqual([defined(name),defined(name,{[name]:'7'})],[String(value),'7'],name);
  assert.ok(server.includes("process.env.LAB_VERSION||'v30'"));
});
test('server.mjs knows engine v30 and its ikernel',async()=>{
  const load=vars=>JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',
    `const {paths}=await import(${JSON.stringify(at('./server.mjs').href)});console.log(JSON.stringify(paths));process.exit();`],
  {env:{PATH:process.env.PATH,LAB_GUEST_VERSION:'0.3.1',...vars},stdio:['ignore','pipe','pipe']}));
  for(const LAB_ENGINE of ['v30','v30dev','v30stats'])assert.equal(load({LAB_ENGINE,LAB_TELEMETRY:'1'})['unkernel-system'],`engine-${LAB_ENGINE}.wasm`);
  assert.throws(()=>load({LAB_ENGINE:'v31'}));
  assert.throws(()=>load({LAB_ENGINE:'v30stats'}),/instrumented CPU engines require LAB_TELEMETRY=1/);
  assert.equal(load({LAB_FAST:'1',LAB_IKERNEL_V30:'1',LAB_IKERNEL_V29:'1',LAB_IKERNEL_V28:'1'})['ikernel-system'],'ikernel-0.3.1-v30');
  assert.equal(load({LAB_FAST:'1',LAB_IKERNEL_V29:'1'})['ikernel-system'],'ikernel-0.3.1-v29');
  assert.throws(()=>load({LAB_IKERNEL_V30:'1'}),/LAB_IKERNEL_V30 requires LAB_FAST=1/);
  const line=start=>server.split('\n').find(l=>l.trim().startsWith(start));
  assert.ok(line('const counters=').includes("'v30stats'")&&!line('const counters=').includes("'v30'"));
  const budget=line('const builtBudget=');
  const at262144=budget.slice(0,budget.lastIndexOf('?262144')); // the list right before that number
  assert.ok(["'v30'","'v30dev'","'v30stats'"].every(name=>at262144.slice(at262144.lastIndexOf('[')).includes(name)));
});
test('worker.mjs passes each flag on, and modules.mjs hands it to the jit-worker',async()=>{
  const passed=({opts:o})=>[o.moduleColoring,o.tfUiWait,o.bgBootSkipCompile,o.moduleColorUiOnly];
  assert.deepEqual(passed(await restored()),FLAGS.map(()=>false));
  for(const [i,name] of FLAGS.entries())assert.deepEqual(passed(await restored({[name]:true})),FLAGS.map((_,n)=>n===i));
  const {opts:o}=await restored(NUMBERS);
  assert.deepEqual([o.moduleColorMod,o.moduleColorMaxMerge,o.tfUiCapMs,o.tfUiCalls,o.tfUiSliceMs],Object.values(NUMBERS));
  /** The first message to a jit-worker. */
  const init=async more=>{
    const {Worker}=globalThis,sent=[];
    globalThis.Worker=class{postMessage(data){sent.push(data);}terminate(){}};
    try{
      const mods=await import(`./modules.mjs?v30init${++serial}`);
      mods.beginModules(1<<20,true,true,false,{asyncJit:true,jitWorkers:1,live:{pack:'0'},...more});
    }finally{globalThis.Worker=Worker;}
    const [{live,colorMod,colorUiOnly,colorMaxMerge,bgBootSkip}]=sent;
    return [colorMod,colorUiOnly,colorMaxMerge,bgBootSkip,live.tfUiWait,live.tfUiCapMs,live.tfUiCalls,live.tfUiSliceMs];
  };
  assert.deepEqual(await init({}),[0,false,4,false,false,20,3000,4]);
  assert.deepEqual(await init({moduleColorMod:63,moduleColorUiOnly:true}),[0,true,4,false,false,20,3000,4],'these alone turn nothing on');
  assert.deepEqual(await init({moduleColoring:true,moduleColorMod:63,moduleColorUiOnly:true,moduleColorMaxMerge:8,bgBootSkipCompile:true,tfUiWait:true,tfUiCapMs:5,tfUiCalls:9,tfUiSliceMs:1}),
    [63,true,8,true,true,5,9,1]);
  for(const [mod,used] of [[undefined,64],[NaN,64],[0,64],[-3,1],[1000,64],[7.9,7]])assert.equal((await init({moduleColoring:true,moduleColorMod:mod}))[0],used);
});
