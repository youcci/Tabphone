// SPDX-License-Identifier: AGPL-3.0-only
// v26 JIT host: live super-packing, off-thread TurboFan pre-tier-up, joined duplicate compiles and the
// packing probe. No browser: the real jit-worker.mjs runs in worker threads, and the JitHost under test is
// the one adapter.mjs patches out of the pinned SDK. Regions are synthetic modules in kwemu's exact format,
// and real ones from the newest kwemu harness in tmp/. The SDK and the emitter harness are gitignored; tests that need
// them are reported as skipped where they are absent.
//   node test-v26-jit-host.mjs
import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Worker as Thread} from 'node:worker_threads';
import v8 from 'node:v8';
import vm from 'node:vm';
import {mergeWasmModules,parseJitModule} from './wasm-supermerge.mjs';

v8.setFlagsFromString('--allow-natives-syntax');
v8.setFlagsFromString('--expose-gc');
const gc=vm.runInNewContext('gc');
const isTurboFan=new Function('f','return %IsTurboFanFunction(f)');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const at=path=>new URL(path,import.meta.url);
const SDK=existsSync(at('./vendor/js/core/jit.ts'))?false:'needs vendor/js/core/jit.ts';
const HARNESS_DIR=['./tmp/harness-v26/','./tmp/harness-v25/'].find(d=>existsSync(at(d+'jit.wasm')));
const HARNESS=!SDK&&HARNESS_DIR?false:'needs vendor and tmp/harness-v26 or tmp/harness-v25';
async function until(what,done,ms=15000){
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
const GUARD=[0x20,1,0x50,0x04,0x40,0x42,0,0x0f,0x0b]; // if (cpu == 0) return 0
const LOCALS=[2,1,0x7f,82,0x7e];                      // i32 pointer + 82 i64, as real regions have
function wasm(bodies){
  const T=[0x60,4,0x7e,0x7e,0x7e,0x7e,1,0x7e];
  const env=[3,101,110,118];
  return Uint8Array.from([0,97,115,109,1,0,0,0,
    ...section(1,[1,...T]),
    ...section(2,[2,...env,6,109,101,109,111,114,121,2,3,0,0x80,0x80,4,...env,5,116,97,98,108,101,1,0x70,0,0]),
    ...section(3,[...uleb(bodies.length),...bodies.map(()=>0)]),
    ...section(7,[1,1,102,0,0]),
    ...section(10,[...uleb(bodies.length),...bodies.flatMap(b=>[...uleb(b.length),...b])])]);
}
// Four running values, v = (v + load(cpu + 8j)) ^ c. Their xor is stored and returned, so every step shows.
function work(n,ops){
  const code=[0x20,1,0xa7,0x21,4],v=j=>j%4?4+j%4:0;
  for(let j=0;j<ops;j++)code.push(0x20,v(j),0x20,4,0x29,3,...uleb(8*(j%64)),0x7c,0x42,...sleb(n*131+j),0x85,0x21,v(j));
  return [...code,0x20,4,0x20,0,0x20,5,0x85,0x20,6,0x85,0x20,7,0x85,0x22,0,0x37,3,...uleb(8*(n%64)),0x20,0,0x0b];
}
const region=(n,ops=150)=>wasm([[...LOCALS,...GUARD,...work(n,ops)]]);
// Format v2: the entry's guard calls both clusters with zeros, then it dispatches on x & 1.
const call=k=>[0x42,0,0x42,0,0x42,0,0x42,0,0x10,k,0x1a];
const args=[0x20,0,0x20,1,0x20,2,0x20,3];
const regionV2=(n,ops=150)=>wasm([
  [0,0x20,1,0x50,0x04,0x40,...call(1),...call(2),0x42,0,0x0f,0x0b,
    0x20,0,0x42,1,0x83,0x50,0x04,0x40,...args,0x12,1,0x0b,...args,0x12,2,0x0b],
  [...LOCALS,...GUARD,...work(n,ops)],[...LOCALS,...GUARD,...work(n+1000,ops)]]);

const memory=new WebAssembly.Memory({initial:64,maximum:65536,shared:true});
const env={env:{memory,table:new WebAssembly.Table({initial:1,element:'anyfunc'})}};
const {Instance}=WebAssembly; // one test counts the JitHost's own
const instance=bytes=>new Instance(new WebAssembly.Module(bytes),env).exports;
const CPU=65536n;
/** Result and memory effect of one real entry, from a fixed starting state. */
function effect(f,x){
  const page=new BigInt64Array(memory.buffer,Number(CPU),64);
  for(let i=0;i<64;i++)page[i]=BigInt(i*i+7);
  return [f(x,CPU,0n,0n),...page].join();
}
const SAMPLES=[0n,1n,-5n,123456789n];
function sameCode(a,b,label){
  for(const x of SAMPLES)assert.equal(effect(a,x),effect(b,x),label);
}

// ---- Real regions from kwemu's emitter ------------------------------------------------------------
const PROGRAMS=[['bench','1000','1','10'],['kbench','mem','1'],['kbench','fib','12'],['kbench','fp','1'],['kbench','sha','1'],['kbench','interp','1']];
/** kwemu's test build with its JIT imports. `jit(memory)` returns those imports. */
async function emulator(jit){
  let out='',inst=null;
  const text=new TextDecoder(),dir=at(HARNESS_DIR);
  const bytes=(p,n)=>new Uint8Array(inst.exports.memory.buffer,Number(p),Number(n));
  const imports={env:{host_now_ns:()=>performance.now()*1e6,host_write(fd,p,n){if(fd!==2)out+=text.decode(bytes(p,n));}},unkernel:jit(()=>inst)};
  ({instance:inst}=await WebAssembly.instantiate(readFileSync(new URL('jit.wasm',dir)),imports));
  const elf={bench:readFileSync(new URL('bench.elf',dir)),kbench:readFileSync(new URL('kbench.elf',dir))};
  return {exports:inst.exports,run(argv){
    out='';
    const list=new TextEncoder().encode(argv.join('\0')+'\0'),image=elf[argv[0]];
    const dst=bytes(inst.exports.kwh_buf(BigInt(image.length+list.length)),image.length+list.length);
    dst.set(image);dst.set(list,image.length);
    const status=inst.exports.kwh_run(BigInt(image.length),BigInt(list.length),1);
    return `${status} ${out.trim()}`;
  }};
}
let captured=null;
/** Every region those programs make when kwemu compiles at first sight, in the browser's ABI (mem32, shared). */
async function realRegions(){
  if(captured)return captured;
  const seen=new Map();
  const emu=await emulator(inst=>({
    kw_host_jit_caps:()=>1|2|4|8|16|32|64|128|256|512,kw_host_jit_free(){},
    kw_host_jit_compile(p,n){
      const b=new Uint8Array(inst().exports.memory.buffer,Number(p),Number(n)).slice();
      seen.set(Buffer.from(b).toString('latin1'),b);
      return 0;
    },
  }));
  for(const argv of PROGRAMS)emu.run(argv);
  return captured=[...seen.values()];
}

// ---- One kernel worker (CPU 0), its real jit-worker threads, and vCPUs with the patched JitHost ----
const threads=[],channels=[];
const dir=mkdtempSync(join(tmpdir(),'v26-jit-'));
const {MessageChannel}=globalThis;
globalThis.MessageChannel=function(){const c=new MessageChannel();channels.push(c);return c;};
after(()=>{
  for(const t of threads)void t.terminate();
  for(const c of channels){c.port1.close();c.port2.close();}
  rmSync(dir,{recursive:true,force:true});
});
// stat[0] counts WebAssembly.compile calls in the jit-workers, stat[1] slows each one down by so many ms.
// stat[2] is 1 while a jit-worker stands still.
const stat=new Int32Array(new SharedArrayBuffer(12));
globalThis.Worker=class{
  constructor(){
    this.thread=new Thread(`const {parentPort,workerData}=require('node:worker_threads');
      globalThis.self=globalThis;
      const {stat,url}=workerData,compile=WebAssembly.compile;
      WebAssembly.compile=async b=>{Atomics.add(stat,0,1);const ms=Atomics.load(stat,1);if(ms)await new Promise(r=>setTimeout(r,ms));return compile(b);};
      import(url).then(()=>parentPort.on('message',data=>{
        if(data!=='hold')return self.onmessage({data});
        Atomics.store(stat,2,1);Atomics.wait(stat,2,1);
      }));`,
      {eval:true,workerData:{stat,url:at('./jit-worker.mjs').href}});
    threads.push(this.thread);
  }
  postMessage(data,transfer){this.thread.postMessage(data,transfer);}
  terminate(){return this.thread.terminate();}
};
globalThis.LAB_JIT_V2=true;
let serial=0;
async function patchedHost(modulesUrl){
  process.env.LAB_ASYNC_JIT='1';
  const {adapter}=await import('./adapter.mjs');
  const loaders=[],path=at('./vendor/js/core/jit.ts').pathname;
  adapter.setup({onLoad:(o,fn)=>loaders.push([o.filter,fn])});
  const {contents}=loaders.find(([filter])=>filter.test(path))[1]({path});
  const file=join(dir,`jit${++serial}.ts`);
  assert.equal(contents.split('"../../../modules.mjs"').length,2);
  writeFileSync(file,contents.replace('"../../../modules.mjs"',JSON.stringify(modulesUrl)));
  return (await import(pathToFileURL(file))).JitHost;
}
const LIVE={pack:'1',packN:16,stableMs:150,pretier:true,calls:12000,budgetMs:4,dedup:true};
const BASE=30000; // kwemu's slots start somewhere inside the kernel's table
const STUB=instance(region(9999,1)).f;
async function machine(live,opts={}){
  const main=await import(`./modules.mjs?v26main${++serial}`);
  main.beginModules(16<<20,true,true,false,{asyncJit:true,asyncMinBytes:8,jitWorkers:1,proactiveCluster:false,bootSuperWaitMs:4,postSuperWaitMs:0,live,...opts});
  const cpus=new Map();
  return {main,stats:()=>main.moduleStats(16),async cpu(id){
    if(cpus.has(id))return cpus.get(id);
    let init=null;
    main.initWorker({postMessage:p=>{init=p;}},{cpu:id});
    const url=at(`./modules.mjs?v26cpu${++serial}`).href,mods=await import(url);
    mods.monitor(init.modules,id,init.jitPort,init.jitAsyncPorts);
    const JitHost=await patchedHost(url);
    const table=new WebAssembly.Table({initial:BASE+4096,element:'anyfunc'});
    for(let i=BASE;i<BASE+4096;i++)table.set(i,STUB);
    const jit=new JitHost({memory:()=>memory,memory64:()=>false,log:s=>console.log(s)});
    jit.attach({__indirect_function_table:table});
    const cpu={id,jit,mods,table,get:slot=>table.get(BASE+slot),free:slot=>jit.free(BASE+slot),
      compile(bytes,slot,flags=1){
        const p=(1<<20)+id*65536;
        new Uint8Array(memory.buffer,p,bytes.length).set(bytes);
        assert.ok(jit.compile(p,bytes.length,BASE+slot,flags)>=0);
      }};
    cpus.set(id,cpu);
    return cpu;
  }};
}
const installed=(cpu,slots)=>slots.every(s=>cpu.get(s)!==STUB);
/** One at a time: requests that arrive together may share a super-module already, as in v25. */
async function compileSolo(jobs){
  for(const [bytes,slot,...cpus] of jobs){
    for(const c of cpus)c.compile(bytes,slot);
    await until(`install in slot ${slot}`,()=>cpus.every(c=>installed(c,[slot])));
  }
}
const range=(from,to)=>Array.from({length:to-from},(_,i)=>from+i);

// ---- 1. Merge, guard proof and tail guard ---------------------------------------------------------
test('packs of 16 and 32 regions keep every result and every memory effect',()=>{
  for(const size of [16,32]){
    const raw=range(0,size).map(n=>n%5===4?regionV2(n):region(n));
    const pack=mergeWasmModules(raw,true),{bytes,merged,skipped}=pack;
    assert.ok(WebAssembly.validate(bytes));
    assert.deepEqual([merged.length,skipped.length],[size,0]);
    assert.ok(merged.every(m=>m.zeroSafe),'every zero-cpu guard is proven');
    const packed=instance(bytes);
    raw.forEach((b,i)=>{
      sameCode(instance(b).f,packed[merged[i].exportName],`region ${i} of ${size}`);
      assert.equal(packed[merged[i].exportName](99n,0n,1n,2n),0n);
    });
  }
});
test('the tail guard is left out where it would change the code, and nothing is claimed about unknown openings',()=>{
  // `br` to the function itself: inside an extra block it would land on the block's end and return 0.
  const jump=wasm([[...LOCALS,...GUARD,0x42,7,0x0c,0,0x0b]]);
  const nested=wasm([[...LOCALS,...GUARD,0x02,0x40,0x42,9,0x20,0,0xa7,0x0e,1,1,1,0x0b,0x42,1,0x0b]]);
  for(const [b,want] of [[jump,7n],[nested,9n]]){
    const r=mergeWasmModules([b],true);
    assert.equal(r.merged[0].exportName,'f');
    assert.equal(instance(b).f(0n,CPU,0n,0n),want);
    assert.equal(instance(r.bytes).f(0n,CPU,0n,0n),want);
    assert.equal(instance(r.bytes).f(0n,0n,0n,0n),0n);
  }
  const opens=body=>mergeWasmModules([wasm(body)],true).merged[0].zeroSafe;
  assert.equal(opens([[...LOCALS,...work(1,3)]]),false,'no guard');
  assert.equal(opens([[...LOCALS,0x20,0,...GUARD.slice(2),...work(1,3)]]),false,'guard on another parameter');
  assert.equal(opens([[0,0x20,1,0x50,4,0x40,...call(1),0x42,0,0x0f,0x0b,0x42,1,0x0b],[...LOCALS,...work(1,3)]]),false,'unguarded cluster');
  assert.equal(opens([[0,0x20,1,0x50,4,0x40,...call(0),0x42,0,0x0f,0x0b,0x42,1,0x0b]]),false,'guard that calls itself');
});
test('every real region returns at once for cpu = 0 and writes nothing, alone and packed',{skip:HARNESS},async()=>{
  const real=await realRegions();
  assert.ok(real.length>400,`${real.length} regions`);
  const probe=new WebAssembly.Memory({initial:1,maximum:65536,shared:true});
  const page=new Uint8Array(probe.buffer).fill(0xa5);
  const imports={env:{memory:probe,table:new WebAssembly.Table({initial:1,element:'anyfunc'})}};
  let calls=0,functions=0;
  const check=(bytes,names)=>{
    const x=new WebAssembly.Instance(new WebAssembly.Module(bytes),imports).exports;
    for(const name of names)for(const a of [[0n,0n,0n,0n],[-1n,0n,8n,1n<<40n]]){assert.equal(x[name](...a),0n);calls++;}
  };
  for(const b of real){
    const one=mergeWasmModules([b],true);
    assert.ok(one.merged[0].zeroSafe);
    functions+=parseJitModule(b).codeBodies.length;
    check(b,['f']);check(one.bytes,['f']);
  }
  for(const size of [16,32])for(let i=0;i+1<real.length;i+=size){
    const pack=mergeWasmModules(real.slice(i,i+size),true);
    assert.equal(pack.skipped.length,0);
    assert.ok(pack.merged.every(m=>m.zeroSafe));
    check(pack.bytes,pack.merged.map(m=>m.exportName));
  }
  assert.ok(page.every(v=>v===0xa5),'memory untouched');
  console.log(`  ${HARNESS_DIR}: ${real.length} real regions, ${functions} functions: guard proven on all, ${calls} zero-cpu calls, 0 bytes written`);
});

// ---- 2. TurboFan pre-tier-up ----------------------------------------------------------------------
test('12,000 zero-cpu calls reach TurboFan only with the tail guard',async()=>{
  const cost=(f,cpu,n=400)=>{let best=Infinity;for(let i=0;i<5;i++){const t=performance.now();for(let j=0;j<n;j++)f(0n,cpu,0n,0n);best=Math.min(best,performance.now()-t);}return best/n*1e6;};
  /** Calls until V8 runs TurboFan code, or null. The pauses let its compile thread finish. */
  const promote=async f=>{
    for(let calls=0;calls<12000;){for(let i=0;i<500;i++)f(0n,0n,0n,0n);calls+=500;await sleep(2);if(isTurboFan(f))return calls;}
    return null;
  };
  const real=HARNESS?[]:(await realRegions()).filter(b=>parseJitModule(b).codeBodies.length===1).sort((a,b)=>a.length-b.length);
  const sample=real.length?[.2,.5,.8,.99].map(q=>real[Math.floor(q*real.length)]):[region(1,100),region(2,160),region(3,400)];
  for(const b of sample){
    const plain=instance(b).f,tail=instance(mergeWasmModules([b],true).bytes).f,before=cost(tail,0n,50);
    assert.equal(await promote(plain),null,'emitted guard: still Liftoff');
    const calls=await promote(tail);
    assert.ok(calls,'tail guard: TurboFan');
    console.log(`  ${real.length?'real':'synthetic'} region, ${b.length} B: TurboFan within ${calls} calls; an early return costs ${before.toFixed(0)} ns, then ${cost(tail,0n).toFixed(0)} ns from JS`);
  }
  // Real runs, in pairs so that both tiers see the same load. 300 of them leave the first one in Liftoff.
  const cold=instance(region(4,700)).f,hot=instance(mergeWasmModules([region(4,700)],true).bytes).f;
  assert.ok(await promote(hot));
  const time=f=>{const t=performance.now();for(let j=0;j<20;j++)f(0n,CPU,0n,0n);return (performance.now()-t)*5e4;};
  const pairs=range(0,15).map(()=>[time(cold),time(hot)]).sort((a,b)=>a[0]/a[1]-b[0]/b[1]);
  assert.deepEqual([isTurboFan(cold),isTurboFan(hot)],[false,true]);
  const [before,after]=pairs[7];
  assert.ok(before>after,`median pair: ${before} against ${after} ns`);
  console.log(`  a real run after pre-tier-up takes ${after.toFixed(0)} ns instead of ${before.toFixed(0)} ns (synthetic region, 700 loads)`);
});

// ---- 3. The swap itself, message by message --------------------------------------------------------
test('#swapPackedAsync moves only slots with the exact gen and key, and leaks no instance',{skip:SDK},async t=>{
  const {main,stats}=await machine({...LIVE,pretier:false},{jitWorkers:1});
  const url=at(`./modules.mjs?v26cpu${++serial}`).href,mods=await import(url),port={postMessage(m){this.sent=m;}};
  mods.monitor(main.shared,5,null,port);
  const JitHost=await patchedHost(url),table=new WebAssembly.Table({initial:64,element:'anyfunc'});
  for(let i=1;i<64;i++)table.set(i,STUB);
  const jit=new JitHost({memory:()=>memory,memory64:()=>false});
  jit.attach({__indirect_function_table:table});
  let made=0;
  WebAssembly.Instance=class extends Instance{constructor(...a){super(...a);made++;}};
  t.after(()=>{WebAssembly.Instance=Instance;});
  const raw=range(0,16).map(n=>region(n)),keys=[],p=1<<20;
  const ask=(bytes,slot,flags=1)=>{new Uint8Array(memory.buffer,p,bytes.length).set(bytes);jit.compile(p,bytes.length,slot,flags);return port.sent;};
  const answer=(m,id)=>port.onmessage({data:{t:'compiled',slot:m.slot,gen:m.gen,key:m.key,bytes:m.bytes,module:new WebAssembly.Module(m.bytes),id}});
  raw.forEach((b,i)=>{const m=ask(b,i+1);keys.push(m.key);answer(m,i+1);});
  assert.ok(range(1,17).every(s=>table.get(s)!==STUB));
  const solo=range(1,17).map(s=>table.get(s));

  // Slot 1 freed. Slot 2 freed and compiled again: same code, new gen. Slot 3 overwritten by other code
  // (its cached entry is not that region). Slot 4 being recompiled in place, old code still live.
  jit.free(1);
  jit.free(2);const again=ask(raw[1],2);assert.equal(again.slot,16,'second compile is a local cache hit');
  const other=ask(region(500),3);answer(other,99);
  const grown=ask(region(501),4,1|2);
  const pack=mergeWasmModules(raw,true),module=new WebAssembly.Module(pack.bytes);
  const entry=i=>({slot:i+1,gen:1,key:keys[i],exportName:pack.merged[i].exportName});
  const known=raw.map((_,i)=>({key:keys[i],id:i+1,exportName:pack.merged[i].exportName}));
  const swap=(items,m=module,regions=known)=>{const s=stats();port.onmessage({data:{t:'liveSuperSwap',module:m,items,regions}});
    const e=stats();return [e.livePackSwaps-s.livePackSwaps,e.livePackSkippedStale-s.livePackSkippedStale];};
  const held=[2,3,4].map(s=>table.get(s));
  // Slot 5: right gen, wrong key. Slot 6: right key, wrong gen.
  const items=raw.map((_,i)=>entry(i));items[4].key=keys[5];items[5].gen=2;
  assert.deepEqual(swap(items),[10,6]);
  assert.equal(table.get(1),STUB,'freed slot keeps the stub');
  assert.deepEqual([2,3,4].map(s=>table.get(s)),held,'re-emitted, overwritten and pending slots keep their code');
  assert.deepEqual([5,6].map(s=>table.get(s)),[solo[4],solo[5]],'wrong key or gen');
  for(let i=6;i<16;i++){assert.notEqual(table.get(i+1),solo[i]);sameCode(solo[i],table.get(i+1),`slot ${i+1}`);}
  assert.deepEqual(swap(items),[0,16],'a repeated message changes nothing');

  // A pack none of whose slots match must not leave an instance behind.
  const freed=jit.stats.freed;
  assert.deepEqual(swap(raw.map((_,i)=>({...entry(i),gen:77})),new WebAssembly.Module(pack.bytes),[]),[0,16]);
  assert.equal(jit.stats.freed,freed,'no instance was even made');
  // The pending recompile still lands, and the next compile of packed bytes hits the cache in the pack.
  answer(grown,100);sameCode(instance(region(501)).f,table.get(4),'grown region');
  let packed=table.get(10);jit.free(10);ask(raw[9],10);
  assert.equal(table.get(10),packed,'the next install of the same bytes comes from the pack');
  assert.equal(port.sent.slot,4,'no new compile was requested');

  // Every instance no slot points at is collectable.
  solo.length=held.length=0;packed=null;
  for(let i=0;i<100&&jit.stats.retained;i++){gc();await sleep(5);}
  assert.equal(jit.stats.retained,0,`${jit.stats.freed} freed, ${jit.stats.collected} collected`);
  for(let s=2;s<17;s++)jit.free(s);
  assert.ok(range(1,17).every(s=>table.get(s)===STUB));
  for(let i=0;i<100&&jit.stats.retained;i++){gc();await sleep(5);}
  assert.deepEqual([jit.stats.freed,jit.stats.collected],[made,made],'every instance made was released and collected');
  console.log(`  ${made} instances made, ${jit.stats.freed} released, ${jit.stats.collected} collected`);
});

// ---- 4. End to end, with real jit-worker threads ---------------------------------------------------
for(const packN of [16,32])test(`${packN} stable regions are packed, promoted and swapped live, then repacked`,{skip:SDK},async()=>{
  const m=await machine({...LIVE,packN}),a=await m.cpu(5),b=await m.cpu(6),daemon=await m.cpu(12),half=packN/2;
  m.main.notifyBootSettled();
  // CPU 6 runs half of CPU 5's regions, as sibling threads do. CPU 12 is no UI CPU.
  const slots=range(0,packN),code=slots.map(n=>n%8===7?regionV2(n):region(n));
  await compileSolo(slots.map(s=>[code[s],s,a,...s<half?[b]:[]]));
  await compileSolo(slots.map(s=>[region(3000+s),s+100,daemon]));
  assert.equal(m.stats().livePacksBuilt,0,'first installs do not wait for a pack');
  const solo=slots.map(a.get);
  await until('pack',()=>m.stats().livePackSwaps===packN+half);
  const s1=m.stats();
  assert.deepEqual([s1.livePacksBuilt,s1.livePackRegions,s1.livePackSkippedStale,s1.livePackRepacks],[1,packN,0,0]);
  for(const s of slots){
    assert.notEqual(a.get(s),solo[s]);
    sameCode(solo[s],a.get(s),`slot ${s}`);
    if(s<half)sameCode(solo[s],b.get(s),`sibling slot ${s}`);
  }
  // No guest runs here, so only the jit-worker's calls can have promoted this code. On a busy machine V8 may finish late.
  await until('packed code in TurboFan',()=>slots.every(s=>s%8===7||isTurboFan(a.get(s))));
  assert.ok(s1.turbofanPretiered>0&&s1.turbofanPretierMs>0);
  assert.ok(slots.every(s=>!isTurboFan(daemon.get(s+100))),'background CPUs are left alone');

  // Free regions until fewer than half are live, on both CPUs: the rest go into the next pack.
  const gone=slots.slice(0,half+1),kept=slots.slice(half+1);
  for(const s of gone){a.free(s);if(s<half)b.free(s);}
  const old=kept.map(a.get);
  await compileSolo(range(200,200+gone.length).map(s=>[region(s),s,a]));
  await until('repack',()=>m.stats().livePacksBuilt===2&&m.stats().livePackSwaps===packN+half+packN);
  assert.equal(m.stats().livePackRepacks,1);
  kept.forEach((s,i)=>{assert.notEqual(a.get(s),old[i]);sameCode(old[i],a.get(s),`repacked slot ${s}`);});
  solo.length=old.length=0;
  for(let i=0;i<200&&(a.jit.stats.retained||b.jit.stats.retained);i++){gc();await sleep(5);}
  assert.deepEqual([a.jit.stats.retained,b.jit.stats.retained],[0,0],'solo instances and the first pack are collected');
  const s2=m.stats();
  console.log(`  ${s2.livePacksBuilt} packs, ${s2.livePackSwaps} swaps, ${s2.livePackRepacks} repack; ${s2.turbofanPretiered} promotions seen in ${s2.turbofanPretierMs.toFixed(1)} ms of calls`);
});
test('nothing is promoted or packed during boot or while a touch is active',{skip:SDK},async()=>{
  const m=await machine({...LIVE,stableMs:50}),a=await m.cpu(8),slots=range(0,20);
  await compileSolo(slots.slice(0,10).map(s=>[region(s),s,a]));
  await sleep(250);
  const idle=()=>{const s=m.stats();return [s.livePacksBuilt,s.turbofanPretiered,s.turbofanPretierMs];};
  assert.deepEqual(idle(),[0,0,0],'boot');
  m.main.setTouchActive(true);
  m.main.notifyBootSettled();
  await compileSolo(slots.slice(10).map(s=>[region(s),s,a])); // installs go on during a touch
  await sleep(250);
  assert.deepEqual(idle(),[0,0,0],'touch');
  m.main.setTouchActive(false,0);
  await until('resumes',()=>m.stats().livePackSwaps===16);
});
test('the flags switch each part off',{skip:SDK},async()=>{
  const off=await machine({...LIVE,pack:'0',pretier:false}),a=await off.cpu(5);
  const only=await machine({...LIVE,pack:'0'}),b=await only.cpu(5);
  const v25=await machine(null),c=await v25.cpu(5),slots=range(0,18);
  for(const x of [off,only,v25])x.main.notifyBootSettled();
  await compileSolo(slots.map(s=>[region(s),s,a,b,c]));
  await until('pre-tier without packing',()=>only.stats().turbofanPretiered>0);
  await sleep(400);
  assert.deepEqual([off.stats().livePacksBuilt,off.stats().turbofanPretierMs,only.stats().livePacksBuilt],[0,0,0]);
  assert.ok(!('livePacksBuilt' in v25.stats()));
});

// ---- 5. Duplicate compiles -------------------------------------------------------------------------
test('identical requests share one compile, queued or in flight',{skip:SDK},async()=>{
  async function run(dedup){
    const m=await machine({...LIVE,pack:'0',pretier:false,dedup}),worker=threads.at(-1),a=await m.cpu(5),bg=await m.cpu(12);
    /** Requests [cpu, slot, region] that reach the worker together: [compiles, joined requests so far]. */
    const together=async list=>{
      worker.postMessage('hold');
      await until('hold',()=>Atomics.load(stat,2)===1);
      const before=Atomics.load(stat,0);
      for(const [cpu,slot,n] of list)cpu.compile(region(n),slot);
      Atomics.store(stat,2,0);Atomics.notify(stat,2);
      await until('installs',()=>list.every(([cpu,slot])=>installed(cpu,[slot])));
      for(const [cpu,slot,n] of list)sameCode(instance(region(n)).f,cpu.get(slot),`cpu ${cpu.id} region ${n}`);
      return [Atomics.load(stat,0)-before,m.stats().dedupHits];
    };
    const result=[];
    // Boot: a UI CPU wants seven regions in three slots each, then one that a background CPU wants too.
    result.push(await together(range(1,8).flatMap(n=>[0,20,40].map(k=>[a,n+k,n]))));
    result.push(await together([[bg,8,8],[a,8,8]]));
    // Post-boot nothing waits in a queue: three more CPUs ask while the first compile runs.
    m.main.notifyBootSettled();
    result.push(await together([[bg,9,9],[a,9,9],[await m.cpu(6),9,9],[await m.cpu(8),9,9]]));
    return result;
  }
  Atomics.store(stat,1,60); // each compile takes 60 ms
  try{
    // Queued duplicates no longer split a batch: one super-module of seven regions instead of three modules.
    assert.deepEqual(await run(true),[[1,14],[1,15],[1,18]]);
    // v25 shared compiles in flight already.
    assert.deepEqual(await run(false),[[3,0],[1,0],[1,0]]);
  }finally{Atomics.store(stat,1,0);}
  console.log('  27 requests for 9 regions: 18 joined another one, 3 compiles; 5 compiles with LAB_JIT_DEDUP=0');
});

// ---- 6. Startup probe ------------------------------------------------------------------------------
test('LAB_LIVE_SUPERPACK=auto measures packing at startup and acts on it',{skip:SDK},async()=>{
  const m=await machine({...LIVE,pack:'auto'}),a=await m.cpu(5);
  await until('probe',()=>m.stats().packProbePackedNs>0);
  const {packProbeSoloNs:solo,packProbePackedNs:packed}=m.stats();
  m.main.notifyBootSettled();
  await compileSolo(range(0,16).map(s=>[region(s),s,a]));
  const pays=solo>packed*1.15;
  if(pays)await until('pack',()=>m.stats().livePackSwaps===16);
  else{await sleep(800);assert.equal(m.stats().livePacksBuilt,0);}
  console.log(`  ${solo.toFixed(1)} ns per visit one per module, ${packed.toFixed(1)} ns packed 16: ${(solo/packed).toFixed(2)}x, packing ${pays?'on':'off'}`);
});

test('visits to many regions, one per module and 16 per module',async()=>{
  // Zero-cpu calls to 256 regions in turn, in TurboFan: what is left is the cost of reaching each region.
  const count=256,raw=range(0,count).map(n=>region(n)),table=new WebAssembly.Table({initial:count,element:'anyfunc'});
  const body=[1,1,0x7f,3,0x40,0x20,1,0x21,2,3,0x40,...Array(4).fill([0x42,0]).flat(),0x20,2,0x41,1,0x6b,0x22,2,0x11,0,0,0x1a,0x20,2,0x0d,0,0x0b,0x20,0,0x41,1,0x6b,0x22,0,0x0d,0,0x0b,0x0b];
  const {d}=new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from([0,97,115,109,1,0,0,0,...section(1,[2,0x60,4,0x7e,0x7e,0x7e,0x7e,1,0x7e,0x60,2,0x7f,0x7f,0]),
    ...section(2,[1,3,101,110,118,5,116,97,98,108,101,1,0x70,0,0]),...section(3,[1,1]),...section(7,[1,1,100,0,0]),...section(10,[1,...uleb(body.length),...body])])),{env:{table}}).exports;
  const layouts=[1,16].map(per=>range(0,count/per).flatMap(i=>{
    const {bytes,merged}=mergeWasmModules(raw.slice(i*per,(i+1)*per),true),x=instance(bytes);
    return merged.map(m=>x[m.exportName]);
  }));
  const show=fns=>fns.forEach((f,i)=>table.set(i,f));
  for(const fns of layouts){show(fns);for(let i=0;i<60&&!fns.every(isTurboFan);i++){d(200,count);await sleep(5);}assert.ok(fns.every(isTurboFan));}
  const best=[Infinity,Infinity];
  for(let round=0;round<12;round++)layouts.forEach((fns,k)=>{show(fns);d(20,count);const t=performance.now();d(200,count);best[k]=Math.min(best[k],(performance.now()-t)*1e6/200/count);});
  console.log(`  ${count} regions of ${raw[0].length} B: ${best[0].toFixed(1)} ns per visit one per module, ${best[1].toFixed(1)} ns packed 16: ${(best[0]/best[1]).toFixed(2)}x`);
});

// ---- 7. Real guest programs across live swaps ------------------------------------------------------
test('guest programs give the same output when their regions are packed under them',{skip:HARNESS},async()=>{
  const heavy=[['bench','20000','1','12'],['kbench','mem','1'],['kbench','fib','16'],['kbench','fp','1'],['kbench','sha','1'],['kbench','interp','1']];
  async function runAll(...sizes){
    const {main,stats}=await machine({...LIVE,pretier:false});
    const url=at(`./modules.mjs?v26cpu${++serial}`).href,mods=await import(url),port={postMessage(){}};
    // CPU 5 without async compiles, so kwemu runs each region at once; this test plays the jit-worker.
    mods.monitor({...main.shared,asyncJit:false},5,null,port);
    const JitHost=await patchedHost(url),solo=new Map();
    const slots=new Int32Array(main.shared.jitLive,mods.liveHeader+5*mods.liveSlots*12,mods.liveSlots*3);
    let jit=null,packs=0;
    const emu=await emulator(inst=>{
      jit=new JitHost({memory:()=>inst().exports.memory,memory64:()=>true,log:s=>console.log(s)});
      const imports=jit.imports();
      return {...imports,
        kw_host_jit_caps:()=>jit.caps()|4, // compile at first sight
        kw_host_jit_free(slot){solo.delete(slot);imports.kw_host_jit_free(slot);},
        kw_host_jit_compile(p,n,slot,flags){
          const bytes=new Uint8Array(inst().exports.memory.buffer,Number(p),Number(n)).slice(),r=imports.kw_host_jit_compile(p,n,slot,flags);
          if(r<0)return r;
          solo.set(slot,bytes);
          if(sizes.length&&solo.size>=sizes[packs%sizes.length]){
            const list=[...solo],pack=mergeWasmModules(list.map(x=>x[1]),true);
            const items=pack.merged.map(x=>{const s=list[x.index][0];return {slot:s,gen:slots[(s&(mods.liveSlots-1))*3],key:mods.slotKey(s),exportName:x.exportName};});
            port.onmessage({data:{t:'liveSuperSwap',module:new WebAssembly.Module(pack.bytes),items,regions:[]}});
            solo.clear();packs++;
          }
          return r;
        }};
    });
    jit.attach(emu.exports);
    const out=heavy.map(argv=>emu.run(argv));
    return {out,packs,swaps:stats().livePackSwaps,stale:stats().livePackSkippedStale,stats:jit.stats};
  }
  const plain=await runAll();
  assert.ok(plain.out.every(o=>o.startsWith('0 ')),plain.out.join('\n'));
  const live=await runAll(16,32);
  assert.deepEqual(live.out,plain.out);
  assert.deepEqual([live.stale,live.stats.failed],[0,0]);
  assert.ok(live.packs>10&&live.swaps>200,`${live.packs} packs, ${live.swaps} swaps`);
  console.log(`  ${heavy.length} programs, ${live.stats.compiled} compiles, ${live.packs} packs of 16 and 32 in turn, ${live.swaps} slots swapped mid-run: identical output`);
});

// ---- 8. A compile request never waits for idle work ------------------------------------------------
test('first installs stay as fast while the jit-worker promotes and packs',{skip:SDK},async()=>{
  const start=async live=>{
    const m=await machine(live),a=await m.cpu(5),backlog=range(0,150);
    m.main.notifyBootSettled();
    // Enough regions to keep the idle loop working through the whole measurement.
    for(const s of backlog)a.compile(region(s,700),s);
    await until('backlog',()=>installed(a,backlog));
    return {m,a,ms:[]};
  };
  // Taking turns, both sides see the same machine load.
  const v25=await start(null),v26=await start({...LIVE,stableMs:100});
  for(const i of range(0,60))for(const {a,ms} of [v25,v26]){
    await sleep(4);
    const slot=1000+i,t=performance.now();
    a.compile(region((a===v25.a?5000:6000)+i),slot);
    while(a.get(slot)===STUB)await new Promise(setImmediate);
    ms.push(performance.now()-t);
  }
  const [idle,busy]=[v25,v26].map(({ms})=>ms.sort((x,y)=>x-y)),work=v26.m.stats().turbofanPretierMs;
  assert.ok(work>5,'the idle loop was working');
  // A loop that held up the port showed 13 ms here against 1 ms.
  assert.ok(busy[54]<idle[54]*2+3,`p90 ${busy[54]} against ${idle[54]} ms`);
  console.log(`  request to install: p50 ${idle[30].toFixed(2)} ms, p90 ${idle[54].toFixed(2)} ms as in v25; p50 ${busy[30].toFixed(2)} ms, p90 ${busy[54].toFixed(2)} ms during idle work (${work.toFixed(0)} ms of calls)`);
});

// ---- 9. Kernel ABI ---------------------------------------------------------------------------------
const ENGINES=['./engine-v25.wasm','./engine-v26.wasm'].filter(f=>existsSync(at(f)));
test('the kernel keeps its 80 imports and 20 exports',{skip:ENGINES.length?false:'needs engine-v25.wasm or engine-v26.wasm'},async()=>{
  for(const file of ENGINES){
    const engine=await WebAssembly.compile(readFileSync(at(file)));
    assert.deepEqual([WebAssembly.Module.imports(engine).length,WebAssembly.Module.exports(engine).length],[80,20],file);
  }
  console.log('  '+ENGINES.join(', '));
});
