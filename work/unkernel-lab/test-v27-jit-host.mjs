// SPDX-License-Identifier: AGPL-3.0-only
// v27 JIT host: TurboFan before install, refused compiles, the OPFS cache with its CPU masks, stored
// super-modules in TurboFan, branch hints and the execution profile. No browser: the real jit-worker.mjs runs in
// worker threads, on an OPFS made of plain files, and the JitHost is the one adapter.mjs patches out of the pinned
// SDK. Regions are synthetic modules in kwemu's exact format, and real ones from the newest kwemu harness in tmp/.
// The SDK, the harnesses and the emitter are gitignored; tests that need them are skipped where they are absent.
//   node test-v27-jit-host.mjs
import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {appendFileSync,cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,truncateSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {Worker as Thread} from 'node:worker_threads';
import v8 from 'node:v8';
import {compilerTraceListener,createFrameTrace,frameSnapshot,frameWriter,traceMainJit} from './frame-trace.mjs';
import {CAP_EMIT,REGION,createEmitter,isRegion,stampOf} from './jit-emitter.mjs';
import {lz4Decompress} from './lz4.mjs';
import {mergeWasmModules,parseJitModule} from './wasm-supermerge.mjs';

v8.setFlagsFromString('--allow-natives-syntax');
const isTurboFan=new Function('f','return %IsTurboFanFunction(f)');
const at=path=>new URL(path,import.meta.url);
const SDK=existsSync(at('./vendor/js/core/jit.ts'))?false:'needs vendor/js/core/jit.ts';
const HARNESS_DIR=['./tmp/harness-v27/','./tmp/harness-v26/'].find(d=>existsSync(at(d+'jit.wasm')));
const HARNESS=!SDK&&HARNESS_DIR?false:'needs vendor and tmp/harness-v27 or tmp/harness-v26';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const range=(from,to)=>Array.from({length:to-from},(_,i)=>from+i);
async function until(what,done,ms=30000){
  const end=performance.now()+ms;
  while(!done()){
    if(performance.now()>end)throw Error('timed out: '+what);
    await sleep(5);
  }
}

// ---- Regions in kwemu's module format -------------------------------------------------------------
const uleb=n=>{const out=[];do{const b=n&127;n>>>=7;out.push(n?b|128:b);}while(n);return out;};
const sleb=n=>{const out=[];for(;;){const b=n&127;n>>=7;if((n===0&&!(b&64))||(n===-1&&(b&64)))return [...out,b];out.push(b|128);}};
const section=(id,p)=>[id,...uleb(p.length),...p];
const custom=(name,p)=>section(0,[name.length,...Buffer.from(name),...p]);
const GUARD=[0x20,1,0x50,0x04,0x40,0x42,0,0x0f,0x0b]; // if (cpu == 0) return 0
const locals=n=>[2,1,0x7f,...uleb(n-1),0x7e];         // an i32 pointer and i64 values; v26 always had 82 of them
const WIDTHS=[5,12,14,18,82];
/** `extra` goes right before the code, where the toolchain convention puts branch hints. */
function wasm(bodies,extra=[]){
  const T=[0x60,4,0x7e,0x7e,0x7e,0x7e,1,0x7e];
  const env=[3,101,110,118];
  return Uint8Array.from([0,97,115,109,1,0,0,0,
    ...section(1,[1,...T]),
    ...section(2,[2,...env,6,109,101,109,111,114,121,2,3,0,0x80,0x80,4,...env,5,116,97,98,108,101,1,0x70,0,0]),
    ...section(3,[...uleb(bodies.length),...bodies.map(()=>0)]),
    ...section(7,[1,1,102,0,0]),...extra,
    ...section(10,[...uleb(bodies.length),...bodies.flatMap(b=>[...uleb(b.length),...b])])]);
}
// Four running values, v = (v + load(cpu + 8j)) ^ c. Their xor is stored and returned, so every step shows.
function work(n,ops){
  const code=[0x20,1,0xa7,0x21,4],v=j=>j%4?4+j%4:0;
  for(let j=0;j<ops;j++)code.push(0x20,v(j),0x20,4,0x29,3,...uleb(8*(j%64)),0x7c,0x42,...sleb(n*131+j),0x85,0x21,v(j));
  return [...code,0x20,4,0x20,0,0x20,5,0x85,0x20,6,0x85,0x20,7,0x85,0x22,0,0x37,3,...uleb(8*(n%64)),0x20,0,0x0b];
}
const region=(n,ops=40,width=14)=>wasm([[...locals(width),...GUARD,...work(n,ops)]]);
// Format v2: the entry's guard calls both clusters with zeros, then it dispatches on x & 1.
const call=k=>[0x42,0,0x42,0,0x42,0,0x42,0,0x10,k,0x1a];
const args=[0x20,0,0x20,1,0x20,2,0x20,3];
const regionV2=(n,ops=40,width=14)=>wasm([
  [0,0x20,1,0x50,0x04,0x40,...call(1),...call(2),0x42,0,0x0f,0x0b,
    0x20,0,0x42,1,0x83,0x50,0x04,0x40,...args,0x12,1,0x0b,...args,0x12,2,0x0b],
  [...locals(width),...GUARD,...work(n,ops)],[...locals(width),...GUARD,...work(n+1000,ops)]]);
let sets=0;
/** Regions of one test's own. V8 shares the code of equal modules, and with it the tier that it is in. */
function numbers(){
  const base=1000*++sets,own=(n,...shape)=>region(base+n,...shape);
  own.v2=(n,...shape)=>regionV2(base+n,...shape);
  return own;
}
const BROKEN=wasm([[...locals(14),...GUARD,0x0b]]); // returns nothing: merges, but V8 refuses it

const memory=new WebAssembly.Memory({initial:64,maximum:65536,shared:true});
const env={env:{memory,table:new WebAssembly.Table({initial:1,element:'anyfunc'})}};
const instance=bytes=>new WebAssembly.Instance(new WebAssembly.Module(bytes),env).exports;
const CPU=65536n;
/** Result and memory effect of one real entry, from a fixed starting state. */
function effect(f,x){
  const page=new BigInt64Array(memory.buffer,Number(CPU),64);
  for(let i=0;i<64;i++)page[i]=BigInt(i*i+7);
  return [f(x,CPU,0n,0n),...page].join();
}
function sameCode(a,b,label){
  for(const x of [0n,1n,-5n,123456789n])assert.equal(effect(a,x),effect(b,x),label);
}

/** kwemu's test build on some of its programs, with JIT imports that see every region it makes. */
async function programs(dir,file,list,imports){
  let inst=null;
  const bytes=(p,n)=>new Uint8Array(inst.exports.memory.buffer,Number(p),Number(n));
  ({instance:inst}=await WebAssembly.instantiate(readFileSync(new URL(file,dir)),
    {env:{host_now_ns:()=>performance.now()*1e6,host_write(){}},unkernel:{kw_host_jit_free(){},...imports(bytes)}}));
  for(const argv of list){
    const line=new TextEncoder().encode(argv.join('\0')+'\0'),image=readFileSync(new URL(argv[0]+'.elf',dir));
    const dst=bytes(inst.exports.kwh_buf(BigInt(image.length+line.length)),image.length+line.length);
    dst.set(image);dst.set(line,image.length);
    inst.exports.kwh_run(BigInt(image.length),BigInt(line.length),1);
  }
}
let captured=null;
/** Every region those programs make when kwemu compiles at first sight, in the browser's ABI (mem32, shared). */
async function realRegions(){
  if(captured)return captured;
  const seen=new Map();
  await programs(at(HARNESS_DIR),'jit.wasm',[['bench','1000','1','10'],['kbench','mem','1'],['kbench','fib','12'],['kbench','fp','1'],['kbench','sha','1'],['kbench','interp','1']],
    bytes=>({kw_host_jit_caps:()=>1|2|4|8|16|32|64|128|256|512,
      kw_host_jit_compile(p,n){const b=bytes(p,n).slice();seen.set(Buffer.from(b).toString('latin1'),b);return 0;}}));
  return captured=[...seen.values()];
}

// ---- One kernel worker (CPU 0), its real jit-worker thread on a file-backed OPFS, and vCPUs --------
const scratch=mkdtempSync(join(tmpdir(),'v27-jit-'));
const threads=[],channels=[];
const {MessageChannel}=globalThis;
globalThis.MessageChannel=function(){const c=new MessageChannel();channels.push(c);return c;};
after(()=>{
  for(const t of threads)void t.terminate();
  for(const c of channels){c.port1.close();c.port2.close();}
  rmSync(scratch,{recursive:true,force:true});
});
// What a worker and its test share: standing still, fsyncs, closed files, no space left, fsyncs before the last write.
const HOLD=0,SYNCS=1,CLOSED=2,FULL=3,LAST=4;
// The newest emitter, and the test build of the engine it belongs to.
const [EMITTER,ENGINE]=[['./tmp/harness-v27/jit-emitter.wasm','./tmp/harness-v27/'],['./jit-emitter.wasm','./tmp/harness-v26-emitter/']]
  .find(([file,dir])=>existsSync(at(file))&&existsSync(at(dir+'jit.wasm')))??[];
const ASSETS={lz4:fileURLToPath(at('./lz4.wasm')),'jit-emitter':EMITTER&&fileURLToPath(at(EMITTER))};
let next=null; // { disk, assets, url } for the next Worker, and what it became
globalThis.Worker=class{
  constructor(){
    this.stat=new Int32Array(new SharedArrayBuffer(20));
    this.thread=new Thread(`const {parentPort,workerData}=require('node:worker_threads');
      const fs=require('node:fs'),{basename,join}=require('node:path');
      globalThis.self=globalThis;
      const {log}=console;
      console.log=line=>{if(!line.includes('Liftoff prewarm'))log(line);};
      const {stat,disk,assets,url}=workerData;
      function open(file){
        const fd=fs.openSync(file,fs.constants.O_RDWR|fs.constants.O_CREAT);
        return {
          getSize:()=>fs.fstatSync(fd).size,
          read:(b,{at})=>fs.readSync(fd,b,0,b.byteLength,at),
          write(b,{at}){
            if(Atomics.load(stat,${FULL}))throw Error('QuotaExceededError');
            Atomics.store(stat,${LAST},Atomics.load(stat,${SYNCS}));
            return fs.writeSync(fd,b,0,b.byteLength,at);
          },
          truncate:n=>fs.ftruncateSync(fd,n),
          flush(){Atomics.add(stat,${SYNCS},1);},
          close(){fs.closeSync(fd);Atomics.add(stat,${CLOSED},1);},
        };
      }
      const folder=path=>({
        async getDirectoryHandle(name){fs.mkdirSync(join(path,name),{recursive:true});return folder(join(path,name));},
        getFileHandle:async name=>({createSyncAccessHandle:async()=>open(join(path,name))}),
      });
      Object.defineProperty(globalThis,'navigator',{value:disk?{storage:{getDirectory:async()=>folder(disk)}}:{}});
      globalThis.fetch=async u=>{
        const file=assets[basename(u.pathname)];
        return {ok:!!file&&fs.existsSync(file),arrayBuffer:async()=>fs.readFileSync(file)};
      };
      import(url).then(()=>parentPort.on('message',data=>{
        if(data==='ping')return parentPort.postMessage('pong');
        if(data!=='hold'){self.onmessage({data});return self.listener?.({data});}
        Atomics.store(stat,${HOLD},1);Atomics.wait(stat,${HOLD},1);
      }));`,{eval:true,workerData:{stat:this.stat,...next}});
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
const keyOf=bytes=>BigInt('0x'+createHash('sha1').update(bytes).digest('hex').slice(0,15)+'0');
const store=()=>mkdtempSync(join(scratch,'opfs-'));
/** The options are those that worker.mjs passes. `disk`: a directory that stands for the origin's OPFS. */
async function machine({disk=null,assets=ASSETS,url=at('./jit-worker.mjs').href,limit=16<<20,live,trace=null,...opts}={}){
  const main=await import(`./modules.mjs?v27main${++serial}`),made=next={disk,assets,url};
  const begin=trace?(...args)=>traceMainJit(main.beginModules,args,()=>main.shared,trace,frameWriter(trace)):main.beginModules;
  begin(limit,true,true,false,{asyncJit:true,asyncMinBytes:8,jitWorkers:1,proactiveCluster:false,bootSuperWaitMs:4,postSuperWaitMs:0,
    live:{pack:'0',packN:16,stableMs:150,pretier:false,calls:12000,budgetMs:4,dedup:true,...live},opfsJit:!!disk,engineDigest:disk?'engine-a':'',...opts});
  const {worker}=made,cpus=new Map();
  const m={main,worker,stat:worker.stat,stats:()=>main.moduleStats(16),
    /** Resolves once the worker has handled everything posted to it so far. Its MessagePorts are not in that order. */
    sync(){return new Promise(resolve=>{worker.thread.once('message',resolve);worker.postMessage('ping');});},
    /** OPFS is open: jit-worker closes meta-s0.json last. */
    async ready(){await until('OPFS',()=>Atomics.load(worker.stat,CLOSED)>0);await m.sync();},
    async settle(){main.notifyBootSettled();await m.sync();},
    async flush(){main.notifyOpfsFlush();await m.sync();},
    async close(){worker.postMessage({t:'close'});await m.sync();await worker.terminate();},
    /** Everything that `post` sends reaches the worker together. */
    async together(post){
      worker.postMessage('hold');
      await until('hold',()=>Atomics.load(worker.stat,HOLD)===1);
      const answers=post();
      await sleep(20); // the messages need a moment to arrive
      Atomics.store(worker.stat,HOLD,0);Atomics.notify(worker.stat,HOLD);
      return Promise.all(answers);
    },
    /** A CPU that speaks the jit-worker's protocol itself. */
    client(id){
      let init=null,slots=0;
      main.initWorker({postMessage:p=>{init=p;}},{cpu:id});
      const port=init.jitAsyncPorts[0],got=[],waiting=new Map();
      port.onmessage=({data})=>{
        got.push(data);
        if(data.t!=='prewarm-batch')for(const item of data.items??[data])waiting.get(item.slot)?.({module:data.module,...item,t:data.t});
      };
      const c={id,got,
        /** Request a region; resolves to the answer for its slot, with the time that took. */
        ask(bytes,extra){
          const slot=++slots,start=performance.now();
          port.postMessage({t:'compile',slot,gen:slot+7,key:keyOf(bytes),bytes:bytes.slice(),...extra});
          return new Promise(resolve=>waiting.set(slot,answer=>resolve({...answer,ms:performance.now()-start})));
        },
        use(bytes,uses=1){port.postMessage({t:'record',key:keyOf(bytes),bytes,uses});},
        prewarmed:()=>got.flatMap(data=>data.t==='prewarm-batch'&&!data.cluster?data.items:[])};
      return c;
    },
    /** A CPU with the patched JitHost. */
    async cpu(id){
      if(cpus.has(id))return cpus.get(id);
      let init=null;
      main.initWorker({postMessage:p=>{init=p;}},{cpu:id});
      const url=at(`./modules.mjs?v27cpu${++serial}`).href,mods=await import(url);
      mods.monitor(init.modules,id,init.jitPort,init.jitAsyncPorts);
      const JitHost=await patchedHost(url);
      const table=new WebAssembly.Table({initial:BASE+4096,element:'anyfunc'});
      for(let i=BASE;i<BASE+4096;i++)table.set(i,STUB);
      const jit=new JitHost({memory:()=>memory,memory64:()=>false,log:()=>{}});
      jit.attach({__indirect_function_table:table});
      const cpu={id,jit,mods,get:slot=>table.get(BASE+slot),free:slot=>jit.free(BASE+slot),
        compile(bytes,slot,flags=1){
          const p=(1<<20)+id*65536;
          new Uint8Array(memory.buffer,p,bytes.length).set(bytes);
          assert.ok(jit.compile(p,bytes.length,BASE+slot,flags)>=0);
        },
        installed:slots=>slots.every(s=>cpu.get(s)!==STUB)};
      cpus.set(id,cpu);
      return cpu;
    }};
  return m;
}
const run=({module,exportName})=>new WebAssembly.Instance(module,env).exports[exportName];
/** V8 leaves the modules that are compiled during `fn` in Liftoff code. */
async function withoutTurboFan(fn){
  v8.setFlagsFromString('--wasm-tiering-budget=2147483647');
  try{return await fn();}finally{v8.setFlagsFromString('--wasm-tiering-budget=13000000');}
}
const mask=(...cpus)=>cpus.reduce((m,id)=>m|1<<id,0);
const FOLDER='tabphone-v10-jit-cache';
/** The records in one of jit-worker's logs: [{ key, mask, bytes }]. */
function log(disk,name){
  const file=join(disk,FOLDER,name),out=[];
  if(!existsSync(file))return out;
  const b=readFileSync(file),v=new DataView(b.buffer,b.byteOffset,b.length);
  for(let p=0;p+28<=b.length;){
    const [magic,hi,lo,raw,flags,size,cpuMask]=range(0,7).map(i=>v.getUint32(p+4*i,true)),data=b.subarray(p+28,p+28+size);
    assert.equal(magic,0x54504a33);
    if(data.length<size)break; // being written
    out.push({key:BigInt(hi)<<32n|BigInt(lo),mask:cpuMask,bytes:flags?lz4Decompress(data,raw):data,at:p,size});
    p+=28+size;
  }
  return out;
}
const ui=disk=>log(disk,'ui-cache-s0.bin'),boot=disk=>log(disk,'cache-s0.bin');
const records=disk=>[...ui(disk),...boot(disk)]; // in the order in which a restart reads them
const sizes=disk=>['ui-cache-s0.bin','cache-s0.bin'].map(name=>statSync(join(disk,FOLDER,name)).size);
const masks=disk=>new Map(records(disk).map(r=>[r.key,r.mask]));

// ---- 1. Merge: compact locals and branch hints -----------------------------------------------------
test('compact and wide regions keep every result and effect in one super-module',()=>{
  const raw=WIDTHS.flatMap((width,i)=>[region(i,150,width),regionV2(i+50,150,width)]);
  const {bytes,merged,skipped}=mergeWasmModules(raw,true),packed=instance(bytes);
  assert.deepEqual([merged.length,skipped.length],[raw.length,0]);
  raw.forEach((b,i)=>{
    const {exportName,zeroSafe,tiers}=merged[i];
    assert.deepEqual([zeroSafe,tiers],[true,i%2?3:1]);
    sameCode(instance(b).f,packed[exportName],`region ${i}`);
    assert.equal(packed[exportName](99n,0n,1n,2n),0n);
  });
});
const HINTS='metadata.code.branch_hint';
/** Function bodies and branch hints of any module, read without the merger's help. */
function walk(b){
  const u=()=>{let v=0,s=0,c;do{c=b[p++];v|=(c&127)<<s;s+=7;}while(c&128);return v>>>0;};
  const out={sections:[],bodies:[],hints:new Map()};
  let p=8;
  while(p<b.length){
    const id=b[p++],end=u()+p;
    let name=id;
    if(id===0){
      const n=u();
      name=Buffer.from(b.subarray(p,p+=n)).toString();
      if(name===HINTS)for(let funcs=u();funcs>0;funcs--){
        const f=u();
        out.hints.set(f,Array.from({length:u()},()=>{const at=u();assert.equal(u(),1);return [at,b[p++]];}));
      }
      if(name===HINTS)assert.equal(p,end);
    }
    if(id===10)for(let n=u();n>0;n--){const size=u();out.bodies.push(b.subarray(p,p+=size));}
    out.sections.push(name);
    p=end;
  }
  return out;
}
/** Every hint of `raw` must be in the merged module, on the same branch. Returns how many there are. */
function followHints(raw,{bytes,merged}){
  const out=walk(bytes);
  assert.equal(out.sections.indexOf(HINTS),out.sections.indexOf(10)-1,'the hints come right before the code');
  let base=0,seen=0;
  for(const {index} of merged){
    const src=walk(raw[index]);
    src.bodies.forEach((body,f)=>{
      const want=src.hints.get(f)??[],have=out.hints.get(base+f)??[],moved=out.bodies[base+f];
      assert.deepEqual(have.map(h=>h[1]),want.map(h=>h[1]));
      want.forEach(([from],i)=>{
        const to=have[i][0];
        seen++;
        // block; local.get 1; i64.eqz; br_if: what became of the guard's `if`
        if(Buffer.compare(moved.subarray(to-5,to+2),Uint8Array.of(2,0x40,0x20,1,0x50,0x0d,0))===0&&body[from-1]===0x50)return;
        assert.equal(Buffer.compare(moved.subarray(to,to+5),body.subarray(from,from+5)),0,`function ${base+f}, offset ${from}`);
      });
    });
    base+=src.bodies.length;
  }
  return seen;
}
// A v2 entry with a hint on its guard, on a br_if behind a call, and on an `if`. A number of its own behind each of
// the last two tells followHints which one it is.
function hinted(n){
  const bytes=[],hints=[];
  const mark=n=>[0x42,...sleb(n),0x1a];
  const put=(...p)=>bytes.push(...p),branch=(value,...p)=>{hints.push([bytes.length,value]);put(...p);};
  put(0,0x20,1,0x50);branch(0,0x04,0x40);put(...call(1),...call(2),0x42,0,0x0f,0x0b);
  put(0x02,0x40,...args,0x10,1,0x50);branch(0,0x0d,0,...mark(n*3+1000));put(0x0b);
  put(0x20,0,0x42,1,0x83,0x50);branch(1,0x04,0x40,...mark(n*3+1001));put(...args,0x12,1,0x0b,...args,0x12,2,0x0b);
  return {bodies:[bytes,[...locals(14),...GUARD,...work(n,9)],[...locals(18),...GUARD,...work(n+1000,9)]],
    payload:[2,0,...uleb(hints.length),...hints.flatMap(([at,value])=>[...uleb(at),1,value]),2,1,locals(18).length+3,1,0]};
}
test('branch hints stay on their branches when a merge moves the code',async()=>{
  // 48 regions of 3 functions: from the 43rd on, a call takes one byte more.
  const raw=range(0,48).map(n=>{const {bodies,payload}=hinted(n);return wasm(bodies,custom(HINTS,payload));});
  assert.ok(raw.every(b=>parseJitModule(b).hints));
  for(const guard of [false,true]){
    const pack=mergeWasmModules(raw,guard),packed=instance(pack.bytes);
    assert.equal(followHints(raw,pack),48*4);
    raw.forEach((b,i)=>sameCode(instance(b).f,packed[pack.merged[i].exportName],`region ${i}`));
  }
  const real=HARNESS?[]:(await realRegions()).filter(b=>parseJitModule(b).hints);
  let seen=0;
  for(const size of [1,32])for(let i=0;i+1<real.length;i+=size)seen+=followHints(real.slice(i,i+size),mergeWasmModules(real.slice(i,i+size),true));
  console.log(`  ${real.length?HARNESS_DIR:'no harness with branch hints'}: ${real.length} real regions, ${seen} hints followed`);
});
test('no custom section keeps a region out of a super-module or changes its code',()=>{
  const {bodies,payload}=hinted(5),plain=instance(wasm(bodies)).f,other=region(77),same=instance(other).f;
  const check=(b,label)=>{
    const pack=mergeWasmModules([b,other],true);
    assert.equal(pack?.merged.length,2,label);
    const packed=instance(pack.bytes);
    sameCode(plain,packed.f0,label);sameCode(same,packed.f1,label);
    return walk(pack.bytes).hints.size;
  };
  assert.equal(check(wasm(bodies,custom(HINTS,payload)),'intact'),2);
  assert.equal(check(wasm(bodies,[...custom('name',[1,2,3]),...custom('producers',[])]),'unknown sections'),0);
  assert.equal(check(Uint8Array.of(...wasm(bodies),...custom('name',[9])),'behind the code'),0);
  const damaged={
    empty:[],'cut off':payload.slice(0,-2),'bytes left over':[...payload,0],'no such function':[1,9,1,4,1,0],
    'functions out of order':[2,1,0,0,0],'not a branch':[1,0,1,5,1,0],'beyond the body':[1,0,1,...uleb(99999),1,0],
    'unknown value':[1,0,1,4,1,2],'wrong size':[1,0,1,4,2,0],'endless number':[0xff,0xff,0xff,0xff,0xff,0xff],'huge count':[...uleb(0x7fffffff)],
  };
  for(const [label,p] of Object.entries(damaged))assert.equal(check(wasm(bodies,custom(HINTS,p)),label),0,label);
  // Any other damage must at most lose the hints.
  let seed=1;
  const random=n=>(seed=Math.imul(seed,48271)>>>0)%n;
  for(let i=0;i<300;i++){
    const p=payload.slice();
    for(let k=random(3);k>=0;k--)p[random(p.length)]=random(256);
    check(wasm(bodies,custom(HINTS,p)),`damage ${p}`);
  }
});

// ---- 2. TurboFan before install --------------------------------------------------------------------
test('after boot a UI CPU gets TurboFan code, with 5 to 82 locals and one to three functions',{skip:SDK},async()=>{
  const own=numbers();
  const m=await machine({tfBeforeInstall:true,tfInstallCapMs:20000}),a=await m.cpu(5);
  await m.settle();
  const real=HARNESS?[]:await realRegions(),step=Math.max(1,Math.floor(real.length/60));
  const code=[...WIDTHS.flatMap(width=>[2,40,150,600].flatMap(ops=>[own(ops,ops,width),own.v2(ops,ops,width)])),...real.filter((_,i)=>i%step===0)];
  for(const [slot,b] of code.entries()){
    a.compile(b,slot);
    assert.equal(a.get(slot),STUB);
    await until(`region ${slot}`,()=>a.installed([slot]));
    assert.ok(isTurboFan(a.get(slot)),`region ${slot} of ${b.length} B`);
    if(slot<40)sameCode(instance(b).f,a.get(slot),`region ${slot}`);
  }
  const s=m.stats(),n=code.length;
  assert.deepEqual([s.tfBeforeInstall,s.tfHeld,s.tfHeldCapped,s.turbofanPretiered,s.asyncInstalled],[n,n,0,n,n]);
  console.log(`  ${n} regions${real.length?`, ${n-40} of them from ${HARNESS_DIR}`:''}: held ${(s.tfHeldMs/n).toFixed(1)} ms on average, ${(s.turbofanPretierMs/n).toFixed(2)} ms of calls each`);
});
test('Liftoff code is not taken for TurboFan code',()=>withoutTurboFan(async()=>{
  const own=numbers();
  const m=await machine({tfBeforeInstall:true,tfInstallCapMs:20}),a=m.client(5);
  await m.settle();
  const code=range(0,80).map(i=>(i%4?own:own.v2)(i,[2,40,150][i%3],WIDTHS[i%5]));
  const answers=await Promise.all(code.map(b=>a.ask(b)));
  let before,ms=-1;
  do{before=ms;await sleep(500);ms=m.stats().turbofanPretierMs;}while(ms>before); // until every attempt has ended
  const s=m.stats();
  assert.ok(answers.every(r=>r.t.startsWith('compiled')&&!isTurboFan(run(r))));
  // One mistake is allowed. This is about 1,800 checks, and on a machine that is busy enough some interruptions line up.
  assert.ok(s.turbofanPretiered<=1&&s.tfBeforeInstall<=1&&s.tfHeldCapped>=79,JSON.stringify(s));
}));
test('only UI CPUs wait, only after boot, and each no longer than its cap',()=>withoutTurboFan(async()=>{
  const own=numbers();
  const m=await machine({tfBeforeInstall:true,tfInstallCapMs:120,tfFreshCapMs:40}),a=m.client(5),b=m.client(6),daemon=m.client(12);
  const held=()=>{const s=m.stats();return [s.tfHeld,s.tfHeldCapped];};
  await a.ask(own(1));
  assert.deepEqual(held(),[0,0],'boot');
  await m.settle();
  await daemon.ask(own(2));
  assert.deepEqual(held(),[0,0],'background');
  const fresh=await a.ask(own(3)),grown=await a.ask(own(4),{keep:true});
  assert.ok(fresh.ms>=39,`a slot with no code yet: ${fresh.ms} ms`);
  assert.ok(grown.ms>=119,`a slot that keeps its old code: ${grown.ms} ms`);
  assert.deepEqual(held(),[2,2]);
  // Boot compiled region 1. A UI CPU that asks for it now waits too.
  assert.ok((await b.ask(own(1))).ms>=39);
  // Three CPUs, one compile, and three different waits.
  const [x,y,z]=await m.together(()=>[a.ask(own(5),{keep:true}),b.ask(own(5)),daemon.ask(own(5))]);
  assert.ok(x.ms>=119&&y.ms>=39&&z.ms<x.ms);
  assert.deepEqual(held(),[5,5]);
  assert.ok(m.stats().tfHeldMs>=40+120+40+120+40-5);
  // V8 is not asked again and again. Once an attempt has ended, nobody waits for that region.
  for(let i=0;i<50;i++){
    const [n]=held();
    await sleep(100);
    assert.equal((await b.ask(own(4))).cached,true);
    if(held()[0]===n)return;
  }
  assert.fail('still waiting');
}));
test('without LAB_TF_BEFORE_INSTALL nothing waits, and without the pre-tier-up nothing is promoted',async()=>{
  const own=numbers();
  const m=await machine(),a=m.client(5);
  await m.settle();
  for(const n of range(0,5))await a.ask(own(n));
  await sleep(150);
  const s=m.stats();
  assert.deepEqual([s.tfHeld,s.tfBeforeInstall,s.turbofanPretierMs],[0,0,0]);
});
test('a slot keeps its old code until the new one runs in TurboFan',{skip:SDK},async()=>{
  const own=numbers();
  const m=await machine({tfBeforeInstall:true,tfInstallCapMs:20000,tfFreshCapMs:0}),a=await m.cpu(8);
  await m.settle();
  a.compile(own(1),1);
  await until('first code',()=>a.installed([1]));
  // With a cap of 0 a region runs at once. V8 then replaces its code in place.
  const old=a.get(1);
  assert.equal(m.stats().tfHeld,0);
  await until('TurboFan in place',()=>isTurboFan(old));
  a.compile(own(2,600),1,1|2);
  assert.equal(a.get(1),old);
  await until('grown code',()=>a.get(1)!==old);
  assert.ok(isTurboFan(a.get(1)));
  sameCode(instance(own(2,600)).f,a.get(1));
  assert.deepEqual([m.stats().tfHeld,m.stats().tfHeldCapped],[1,0]);
});

// ---- 3. Refused compiles ---------------------------------------------------------------------------
test('a refused compile releases its slot',{skip:SDK},async()=>{
  const own=numbers();
  const m=await machine(),a=await m.cpu(5),{stats}=a.jit;
  const refused=async(slot,flags)=>{const n=stats.failed;a.compile(BROKEN,slot,flags);await until('refusal',()=>stats.failed===n+1);};
  await refused(1);
  assert.equal(a.get(1),STUB);
  a.compile(own(1),1);
  await until('the next compile',()=>a.installed([1]));
  // compile_keep_live: the region that was to grow goes on running, and can grow later.
  const old=a.get(1);
  await refused(1,1|2);
  assert.equal(a.get(1),old);
  a.compile(own(2),1,1|2);
  await until('growth',()=>a.get(1)!==old);
  sameCode(instance(own(2)).f,a.get(1));
  // Freed after a refusal, the slot is what it was, and free() finds what it needs.
  await refused(2);
  await refused(1);
  a.free(2);a.free(1);
  assert.deepEqual([a.get(1),a.get(2),stats.failed],[STUB,STUB,4]);
});
test('refusals and answers count for their own generation only',{skip:SDK},async()=>{
  const own=numbers();
  const {main}=await machine(),url=at(`./modules.mjs?v27cpu${++serial}`).href,mods=await import(url),port={postMessage(data){this.sent=data;}};
  mods.monitor(main.shared,5,null,port);
  const JitHost=await patchedHost(url),table=new WebAssembly.Table({initial:9,element:'anyfunc'});
  for(let i=1;i<9;i++)table.set(i,STUB);
  const jit=new JitHost({memory:()=>memory,memory64:()=>false,log:()=>{}});
  jit.attach({__indirect_function_table:table});
  const ask=(bytes,slot)=>{new Uint8Array(memory.buffer,1<<20,bytes.length).set(bytes);jit.compile(1<<20,bytes.length,slot,1);return port.sent;};
  const refuse=({slot,gen})=>port.onmessage({data:{t:'compile-error',slot,gen}});
  const answer=({slot,gen,key,bytes})=>port.onmessage({data:{t:'compiled',slot,gen,key,bytes,module:new WebAssembly.Module(bytes)}});
  const first=ask(own(1),1);
  jit.free(1);
  const second=ask(own(2),1);
  refuse(first);
  assert.equal(jit.stats.failed,0,'an old refusal');
  answer(second);
  assert.notEqual(table.get(1),STUB);
  const third=ask(own(3),2);
  refuse(third);refuse(third);
  assert.equal(jit.stats.failed,1,'the second refusal finds nothing left to do');
  answer(third);
  assert.equal(table.get(2),STUB,'an answer after the refusal');
});
test('one broken region in a super-module costs only its own requests',async()=>{
  const own=numbers();
  const m=await machine(),a=m.client(5),b=m.client(6),good=range(0,6).map(n=>own(n));
  const answers=await m.together(()=>[...good.map(r=>a.ask(r)),a.ask(BROKEN),b.ask(BROKEN),b.ask(good[2])]);
  assert.deepEqual(answers.map(r=>r.t),[...good.map(()=>'compiled'),'compile-error','compile-error','compiled']);
  assert.deepEqual([answers[6].slot,answers[6].gen,answers[7].slot,answers[7].gen],[7,14,1,8]);
  good.forEach((r,i)=>sameCode(instance(r).f,run(answers[i]),`region ${i}`));
  // It is refused again, not lost, and nothing keeps the good ones from being shared.
  assert.equal((await a.ask(BROKEN)).t,'compile-error');
  assert.equal((await b.ask(good[0])).cached,true);
});
test('a damaged descriptor is refused with its slot and generation',async()=>{
  const own=numbers();
  const m=await machine({offvcpuEmit:true}),a=m.client(5),junk=Uint8Array.from({length:200},(_,i)=>i?i*37:0x4b);
  assert.ok(isRegion(junk));
  for(const list of [[junk],[junk,junk,own(1)]]){
    const answers=await m.together(()=>list.map(b=>a.ask(b)));
    assert.deepEqual(answers.map(r=>r.t),list.map(b=>b===junk?'compile-error':'compiled'));
    assert.ok(answers.every(r=>r.gen===r.slot+7));
  }
});

// ---- 4. What gets written to OPFS, and when --------------------------------------------------------
test('a drag that never pauses does not keep new regions from OPFS',async()=>{
  const own=numbers();
  const disk=store(),m=await machine({disk}),a=m.client(5);
  await m.ready();
  m.main.setTouchActive(true);
  await m.settle();
  const syncs=Atomics.load(m.stat,SYNCS),start=performance.now();
  let n=0;
  // A new region about every 25 ms. v26 put its write off by 2.5 s for each of them.
  while(ui(disk).length<40){
    assert.ok(performance.now()-start<30000,'nothing gets written');
    await a.ask(own(n++));
    await sleep(20);
  }
  const ms=performance.now()-start;
  assert.ok(m.main.isTouchActive());
  assert.equal(Atomics.load(m.stat,SYNCS),syncs,'no fsync during a touch');
  m.main.setTouchActive(false,0);
  await until('the rest',()=>ui(disk).length===n&&Atomics.load(m.stat,SYNCS)>syncs);
  assert.ok(ui(disk).every(r=>r.mask===mask(5)));
  console.log(`  40 regions on disk ${(ms/1000).toFixed(1)} s into the drag, all ${n} after it`);
});
test('a flush or a close writes everything, in boot, during a drag and while compiles run',async()=>{
  const own=numbers();
  const disk=store(),m=await machine({disk}),a=m.client(5),daemon=m.client(12);
  await m.ready();
  await Promise.all(range(0,300).map(n=>a.ask(own(n))));
  await Promise.all(range(300,340).map(n=>daemon.ask(own(n),{hot:true})));
  assert.deepEqual(sizes(disk),[0,0],'writes do not slow the boot down');
  await m.flush();
  assert.deepEqual([boot(disk).length,ui(disk).length],[340,0]);
  m.main.setTouchActive(true);
  await m.settle();
  await Promise.all([...range(400,700).map(n=>a.ask(own(n))),daemon.ask(own(702),{hot:true})]);
  void a.ask(own(701,3000)); // still compiling
  const syncs=Atomics.load(m.stat,SYNCS);
  await m.flush();
  assert.ok(ui(disk).length>=300&&boot(disk).length===341&&Atomics.load(m.stat,SYNCS)>syncs);
  assert.equal(Atomics.load(m.stat,LAST),syncs,'both logs, and only then the slow fsyncs');
  assert.equal(m.stats().opfsBytesWritten,sizes(disk)[0]+sizes(disk)[1]);
  await Promise.all(range(800,1000).map(n=>a.ask(own(n))));
  await m.close();
  const keys=masks(disk);
  assert.ok([...range(0,340),...range(400,700),...range(800,1000)].every(n=>keys.has(keyOf(own(n)))));
  const again=await machine({disk});
  await until('restart',()=>again.stats().opfsLoadedUnique>=keys.size);
  assert.equal(again.stats().opfsLoadedUnique,keys.size);
});
test('once the phone has settled, what boot compiled is written by itself',async()=>{
  const own=numbers();
  const disk=store(),m=await machine({disk}),a=m.client(8);
  await m.ready();
  await Promise.all(range(0,300).map(n=>a.ask(own(n))));
  m.main.setTouchActive(true); // someone swipes right away
  await m.settle();
  await until('the boot queue',()=>boot(disk).length===300,10000);
});
test('a record names every CPU that used its region',async()=>{
  const own=numbers();
  const disk=store(),m=await machine({disk}),[a,b,c,daemon]=[5,6,8,12].map(m.client);
  await m.ready();
  await m.settle();
  for(const cpu of [a,b,daemon])await cpu.ask(own(1));
  await daemon.ask(own(2),{hot:true});
  await daemon.ask(own(3)); // background, and not hot: not worth keeping
  await m.flush();
  const key=n=>keyOf(own(n));
  assert.deepEqual([...masks(disk)],[[key(1),mask(5,6,12)],[key(2),mask(12)]]);
  // One more CPU changes four bytes, not the length.
  const before=sizes(disk),written=m.stats().opfsBytesWritten;
  await c.ask(own(1));
  b.use(own(2)); // from b's own cache: the worker only gets a note
  await b.ask(own(1));
  await m.flush();
  assert.deepEqual([...masks(disk)],[[key(1),mask(5,6,8,12)],[key(2),mask(6,12)]]);
  assert.deepEqual([sizes(disk),m.stats().opfsBytesWritten],[before,written+8]);
});
test('with no space left the compiler goes on, and what is stored stays usable',async()=>{
  const own=numbers();
  const disk=store(),m=await machine({disk}),a=m.client(5);
  await m.ready();
  await m.settle();
  for(const n of range(0,20))await a.ask(own(n));
  await m.flush();
  Atomics.store(m.stat,FULL,1);
  await a.ask(own(20));
  await m.flush();
  Atomics.store(m.stat,FULL,0);
  assert.equal((await a.ask(own(21))).t,'compiled');
  await m.flush();
  assert.equal(ui(disk).length,20);
  await m.close();
  const again=await machine({disk});
  await until('restart',()=>again.stats().opfsLoadedUnique===20);
});

// ---- 5. What a restart does with it ----------------------------------------------------------------
/** Files of a session in which each CPU asked for the regions listed for it. */
async function session(disk,uses,opts){
  const m=await machine({disk,...opts});
  await m.ready();
  await m.settle();
  for(const [id,code] of uses){const c=m.client(id);await Promise.all(code.map(b=>c.ask(b,{hot:true})));}
  await m.close();
}
/** The same with one CPU that has the real JitHost, during boot. */
async function bootSession(disk,id,code){
  const m=await machine({disk}),a=await m.cpu(id);
  await m.ready();
  code.forEach((b,slot)=>a.compile(b,slot));
  await until('first session',()=>a.installed(range(0,code.length)));
  await m.close();
}
test('stored regions go to the CPUs that ran them, and to no other',async()=>{
  const own=numbers();
  const disk=store(),code=range(0,70).map(n=>own(n)),of=(from,to)=>code.slice(from,to);
  await session(disk,[[5,of(0,40)],[8,of(30,60)],[12,of(60,70)]]);
  const m=await machine({disk}),[five,three,twelve]=[5,3,12].map(m.client);
  await until('load',()=>m.stats().opfsLoadedUnique===70);
  const eight=m.client(8); // attaches when everything has been handed out
  const keys=list=>list.map(b=>String(b.key??keyOf(b))).sort();
  await until('delivery',()=>five.prewarmed().length>=40&&eight.prewarmed().length>=30&&twelve.prewarmed().length>=10);
  await sleep(50);
  for(const [cpu,list] of [[five,of(0,40)],[eight,of(30,60)],[twelve,of(60,70)],[three,[]]])assert.deepEqual(keys(cpu.prewarmed()),keys(list),`CPU ${cpu.id}`);
  assert.equal(m.stats().prewarmed,0,'CPU 0 ran none of them');
  // SpringBoard's 40 regions are two super-modules, and run.
  const got=five.prewarmed();
  assert.equal(new Set(got.map(i=>i.module)).size,2);
  for(const item of got)sameCode(instance(code.find(b=>keyOf(b)===item.key)).f,run(item),String(item.key));
  // Another CPU that comes to need one gets the stored code, and its name into the record.
  const r=await three.ask(code[0]);
  assert.deepEqual([r.cached,r.opfs,m.stats().opfsUniqueHits],[true,true,1]);
  await m.flush();
  assert.equal(masks(disk).get(keyOf(code[0])),mask(3,5));
});
test('stored code fills at most half of a CPU\'s own cache',async()=>{
  const own=numbers();
  const disk=store(),code=range(0,120).map(n=>own(n,300));
  await session(disk,[[5,code]]);
  const limit=512<<10,m=await machine({disk,limit}),a=m.client(5);
  await until('load',()=>m.stats().opfsLoadedUnique===120);
  await sleep(100);
  const bytes=a.prewarmed().reduce((n,i)=>n+i.bytes.length,0);
  assert.ok(bytes<=limit/2&&bytes>limit/2-2*code[0].length,`${bytes} of ${limit/2}`);
});
test('stored regions run as 32-region super-modules in TurboFan, without a second install',{skip:SDK},async()=>{
  const own=numbers();
  const disk=store(),slots=range(0,64),code=slots.map(n=>own(n,150,WIDTHS[n%5]));
  await bootSession(disk,5,code);
  const m=await machine({disk,live:{pretier:true}}),a=await m.cpu(5);
  await until('delivery',()=>m.stats().prewarmed===64);
  // The phone still boots. All of these come out of the CPU's own cache.
  slots.forEach(s=>a.compile(code[s],s));
  assert.ok(a.installed(slots));
  const first=slots.map(a.get),s=m.stats();
  assert.deepEqual([s.asyncQueued,s.opfsHits,s.opfsLoadedUnique,s.opfsDeliveries,s.clusterShared],[0,64,64,64,0]);
  await until('TurboFan',()=>first.every(isTurboFan));
  assert.deepEqual(slots.map(a.get),first);
  slots.forEach(s=>sameCode(instance(code[s]).f,a.get(s),`slot ${s}`));
  await until('uses',()=>m.stats().opfsUniqueHits===64);
  assert.equal(a.jit.stats.failed,0);
  // LAB_TURBOFAN_PRETIER=0 leaves them in Liftoff code.
  const off=await machine({disk});
  await until('load',()=>off.stats().opfsLoadedUnique===64);
  await sleep(150);
  assert.equal(off.stats().turbofanPretierMs,0);
});
test('stored regions that a UI CPU wants before they are promoted go first',async()=>{
  const own=numbers();
  const disk=store(),code=range(0,32).map(n=>own(n,150));
  await session(disk,[[5,code]]);
  // Only LAB_TF_BEFORE_INSTALL: nothing promotes them ahead of time.
  const m=await machine({disk,tfBeforeInstall:true,tfInstallCapMs:20000}),a=m.client(6);
  await until('load',()=>m.stats().opfsLoadedUnique===32);
  await m.settle();
  const r=await a.ask(code[9]);
  assert.deepEqual([r.opfs,r.tfReady,isTurboFan(run(r)),m.stats().tfHeld],[true,true,true,1]);
  assert.equal((await a.ask(code[9])).tfReady,true);
  assert.equal(m.stats().tfHeld,1,'once is enough');
});
test('files of another version, engine or emitter are emptied once',async()=>{
  const own=numbers();
  const disk=store(),folder=join(disk,FOLDER);
  // As v26 left them: 24-byte headers with the magic TPJ2.
  mkdirSync(folder);
  const old=own(1),record=new Uint8Array(24+old.length);
  [0x54504a32,1,16,old.length,0,old.length].forEach((word,i)=>new DataView(record.buffer).setUint32(4*i,word,true));
  record.set(old,24);
  for(const name of ['cache-s0.bin','ui-cache-s0.bin'])writeFileSync(join(folder,name),Buffer.concat([record,record]));
  writeFileSync(join(folder,'meta-s0.json'),JSON.stringify({version:2,engineDigest:'engine-a',shard:0}));
  const loads=async(want,opts)=>{
    const m=await machine({disk,...opts});
    await m.ready();
    if(want)await until('load',()=>m.stats().opfsLoadedUnique>=want);else await sleep(30);
    assert.equal(m.stats().opfsLoadedUnique,want);
    const left=sizes(disk);
    await m.close();
    return left;
  };
  assert.deepEqual(await loads(0),[0,0]);
  await session(disk,[[5,range(0,5).map(n=>own(n))],[12,[own(9)]]]);
  assert.ok((await loads(6)).every(size=>size>0));
  assert.deepEqual(await loads(0,{engineDigest:'engine-b'}),[0,0]);
  await session(disk,[[5,[own(1)]]],{engineDigest:'engine-b'});
  await loads(1,{engineDigest:'engine-b'});
  // A session that cannot load its emitter does not know. It leaves the files to the next one.
  const m=await machine({disk,engineDigest:'engine-b',offvcpuEmit:true,assets:{lz4:ASSETS.lz4}}),a=m.client(5);
  await a.ask(own(2));
  await m.flush();
  await m.close();
  await loads(1,{engineDigest:'engine-b'});
});
test('a damaged log loses its end, and only that',async()=>{
  const own=numbers();
  const good=store(),name='ui-cache-s0.bin',code=range(0,20).map(n=>own(n));
  await session(good,[[5,code]]);
  const list=ui(good),end=sizes(good)[0],word=(disk,p,value)=>{
    const file=join(disk,FOLDER,name),b=readFileSync(file);
    b.writeUInt32LE(value,p);
    writeFileSync(file,b);
  };
  const cases={
    'half a record at the end':[19,disk=>truncateSync(join(disk,FOLDER,name),end-10)],
    'half a header at the end':[20,disk=>appendFileSync(join(disk,FOLDER,name),new Uint8Array(20))],
    'noise at the end':[20,disk=>appendFileSync(join(disk,FOLDER,name),createHash('sha512').update('noise').digest())],
    'wrong magic':[7,disk=>word(disk,list[7].at,0)],
    'a length beyond the end':[8,disk=>word(disk,list[8].at+20,1<<20)],
    'a raw length that is not true':[9,disk=>word(disk,list[9].at+12,list[9].bytes.length+1)],
    'no CPU':[10,disk=>word(disk,list[10].at+24,0)],
    'CPUs that do not exist':[11,disk=>word(disk,list[11].at+24,0x10020)],
    'compressed data':[12,disk=>{const file=join(disk,FOLDER,name),b=readFileSync(file);b.fill(0xff,list[12].at+28,list[12].at+28+list[12].size);writeFileSync(file,b);}],
  };
  for(const [label,[left,damage]] of Object.entries(cases)){
    const disk=store();
    cpSync(good,disk,{recursive:true});
    damage(disk);
    // Load what is left, add three regions behind it, and load again.
    await session(disk,[[5,range(100,103).map(n=>own(n))]]);
    assert.equal(ui(disk).length,left+3,label);
    assert.deepEqual(ui(disk).slice(0,left).map(r=>r.key),list.slice(0,left).map(r=>r.key),label);
    const m=await machine({disk});
    await until(label,()=>m.stats().opfsLoadedUnique===left+3);
    await m.close();
  }
});
test('off-vCPU regions are stored as descriptors and compiled at the next start',{skip:EMITTER?false:'needs jit-emitter.wasm and its harness'},async t=>{
  const emitter=createEmitter(new WebAssembly.Module(readFileSync(ASSETS['jit-emitter']))),code=[];
  await programs(at(ENGINE),'jit.wasm',[['hello','x','y z']],bytes=>({
    kw_host_jit_caps:()=>1|2|4|8|16|32|64|128|256|512|1024|CAP_EMIT,
    kw_host_jit_compile(p,n,slot,flags){
      const b=bytes(p,n).slice();
      if(flags&REGION&&code.length<40&&!code.some(c=>Buffer.compare(c,b)===0))code.push(b);
      return flags&REGION?-1:0;
    }}));
  if(!code.length||stampOf(code[0])!==emitter.stamp)return t.skip('jit-emitter.wasm and the harness are from different engines');
  const disk=store(),opts={offvcpuEmit:true,live:{pretier:true}};
  await session(disk,[[5,code]],opts);
  assert.ok(ui(disk).every(r=>isRegion(r.bytes)));
  const m=await machine({disk,...opts}),a=m.client(5);
  await until('delivery',()=>a.prewarmed().length===code.length);
  const got=a.prewarmed();
  assert.ok(new Set(got.map(i=>i.module)).size<=2,'super-modules');
  for(const item of got){
    assert.ok(code.some(b=>Buffer.compare(b,item.bytes)===0));
    assert.equal(run(item)(0n,0n,0n,0n),0n);
  }
  await until('TurboFan',()=>got.every(i=>isTurboFan(run(i))));
  console.log(`  ${code.length} descriptors of ${code[0].length} B and more, stored in ${sizes(disk)[0]} B`);
});

// ---- 6. The execution profile ----------------------------------------------------------------------
test('LAB_OPFS_JIT_PROFILE puts the most used regions first, and believes only its own file',{skip:SDK},async()=>{
  const own=numbers();
  const disk=store(),file=join(disk,FOLDER,'profile-s0.json'),code=range(0,40).map(n=>own(n)),hot=code.filter((_,i)=>i%5===4);
  // Off, there is no such file.
  await bootSession(disk,5,code);
  const key=bytes=>records(disk).find(r=>Buffer.compare(r.bytes,bytes)===0).key;
  assert.deepEqual(readdirSync(join(disk,FOLDER)).sort(),['cache-s0.bin','meta-s0.json','ui-cache-s0.bin']);
  const profile=true,m=await machine({disk,opfsJitProfile:profile}),a=await m.cpu(5),daemon=m.client(12);
  await until('delivery',()=>m.stats().prewarmed===40);
  await m.settle();
  // All from the CPU's own cache, some of them again and again.
  code.forEach((b,i)=>{for(let k=0;k<(hot.includes(b)?20:1);k++)a.compile(b,i);});
  assert.equal((await daemon.ask(code[0],{key:key(code[0])})).opfs,true); // no UI CPU: a use that does not count
  const uses=()=>{const text=existsSync(file)?readFileSync(file,'utf8').split('\n')[1]:'';return text?JSON.parse(text):[];};
  a.compile(BROKEN,99); // its refusal comes after everything the CPU sent before
  await until('the notes',()=>a.jit.stats.failed===1);
  await m.flush();
  assert.deepEqual([m.stats().opfsUniqueHits,m.stats().asyncQueued],[40,1]);
  const rows=uses();
  assert.equal(rows.length,40);
  assert.ok(rows.every(r=>r.length===3&&/^[0-9a-f]{16}$/.test(r[0])&&r[1]===mask(5)&&Number.isInteger(r[2])),'a key, CPUs and a number, nothing else');
  // 1 + 1 + 2 + 4 + 8 after 16 of 20 uses: hot code sends few notes.
  assert.deepEqual(rows.map(r=>r[2]),[...hot.map(()=>16),...range(8,40).map(()=>1)]);
  assert.deepEqual(new Set(rows.slice(0,8).map(r=>BigInt('0x'+r[0]))),new Set(hot.map(key)));
  await m.close();

  const order=async opts=>{
    const m=await machine({disk,...opts}),a=m.client(5);
    await until('delivery',()=>a.prewarmed().length===40);
    const keys=a.prewarmed().map(i=>i.key);
    await m.worker.terminate(); // no close: it would write the file again
    return keys;
  };
  const plain=await order({});
  assert.deepEqual(plain,records(disk).map(r=>r.key),'as stored');
  const saved=readFileSync(file,'utf8'),first=(await order({opfsJitProfile:profile})).slice(0,8);
  assert.deepEqual(new Set(first),new Set(hot.map(key)));
  // Any doubt about the file, and it counts for nothing.
  const [head]=saved.split('\n'),bad={
    'another engine':saved.replace('engine-a','engine-b'),'another version':saved.replace('"version":3','"version":4'),
    'cut off':saved.slice(0,-20),empty:'','no list':`${head}\n{}`,
    'a pointer':`${head}\n${JSON.stringify([...rows.slice(0,39),[...rows[39],0x7ffd1000]])}`,
    'a background CPU':`${head}\n${JSON.stringify(rows.map(r=>[r[0],mask(12),r[2]]))}`,
    'a negative count':`${head}\n${JSON.stringify(rows.map(r=>[r[0],r[1],-r[2]]))}`,
    'a key that is none':`${head}\n${JSON.stringify(rows.map(r=>['zz'+r[0].slice(2),r[1],r[2]]))}`,
    'too long':`${head}\n${JSON.stringify(range(0,1025).map(()=>rows[0]))}`,
  };
  for(const [label,text] of Object.entries(bad)){
    writeFileSync(file,text);
    assert.deepEqual(await order({opfsJitProfile:profile}),plain,label);
  }
});

// ---- 7. With frame tracing -------------------------------------------------------------------------
test('promotions work under the wrappers of frame-trace.mjs, which learn what runs in TurboFan',async()=>{
  const own=numbers();
  // As relay/host.mjs serves it to a traced origin: the listener follows the compiler in the same module.
  const file=join(scratch,'traced.mjs');
  writeFileSync(file,readFileSync(at('./jit-worker.mjs'),'utf8').replaceAll("from './",`from '${at('./').href}`)+
    `\nself.addEventListener=(_,fn)=>{self.listener=fn;};\n${compilerTraceListener()}`);
  const trace=createFrameTrace(1000),m=await machine({url:pathToFileURL(file).href,trace,tfBeforeInstall:true,tfInstallCapMs:20000,tfFreshCapMs:0});
  const a=m.client(5);
  await m.settle();
  const held=await a.ask(own(1),{keep:true}),fresh=await a.ask(own(2));
  assert.deepEqual([held.tfReady,isTurboFan(run(held)),fresh.tfReady],[true,true,false]);
  await until('promotion in place',()=>isTurboFan(run(fresh))&&m.stats().turbofanPretiered===2);
  const slots=kind=>frameSnapshot(trace).events.filter(e=>e.kind===kind).map(e=>[e.cpu,e.slot,e.gen]);
  assert.deepEqual(slots('jit.ready'),[[5,1,8],[5,2,9]]);
  // Older versions of the listener only watch the ports.
  if('jit.tf_ready' in trace.kinds)assert.deepEqual(slots('jit.tf_ready'),[[5,1,8],[5,2,9]]);
});
