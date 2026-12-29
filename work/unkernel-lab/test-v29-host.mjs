// SPDX-License-Identifier: AGPL-3.0-only
// v29 host, wave 1: TurboFan during a gesture, the foreground lane, OPFS writes that wait, block reads that the guest
// waits for before read-ahead, and the release of a restored snapshot. Every one is behind a LAB_* flag that is off
// by default, and each part starts with what happens without it. No browser and no guest: the real jit-worker.mjs
// runs in worker threads on an OPFS made of plain files, as in test-v27-jit-host.mjs.
//   node --test test-v29-host.mjs
import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import v8 from 'node:v8';
import vm from 'node:vm';
import {Worker as Thread} from 'node:worker_threads';
import {LocalDisks} from '../Vetro/web/node/page-disk.mjs';
import {block} from './disks.mjs';
import {checkGuestVm,selectHostProfile} from './host-scaling.mjs';
import {IO_DATA_OFF,IO_SLOTS,IO_SLOT_BASE,IO_SLOT_BYTES,IO_SLOT_STRIDE,IO_STATE_BUSY,IO_STATE_DONE,IO_STATE_ERROR,
  IO_STATE_QUEUED,createIoPool} from './io-pool.mjs';
import {jitCounters,liveHeader} from './modules.mjs';

v8.setFlagsFromString('--allow-natives-syntax');
v8.setFlagsFromString('--expose-gc');
const gc=vm.runInNewContext('gc');
const isTurboFan=new Function('f','return %IsTurboFanFunction(f)');
const at=path=>new URL(path,import.meta.url);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const range=(from,to)=>Array.from({length:to-from},(_,i)=>from+i);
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
/** One function: if (cpu == 0) return 0; then `ops` steps v = (v + load(cpu + 8j)) ^ c on four values. */
function region(n,ops=40){
  const code=[2,1,0x7f,13,0x7e,0x20,1,0x50,0x04,0x40,0x42,0,0x0f,0x0b,0x20,1,0xa7,0x21,4],v=j=>j%4?4+j%4:0;
  for(let j=0;j<ops;j++)code.push(0x20,v(j),0x20,4,0x29,3,...uleb(8*(j%64)),0x7c,0x42,...sleb(n*131+j),0x85,0x21,v(j));
  code.push(0x20,4,0x20,0,0x20,5,0x85,0x20,6,0x85,0x20,7,0x85,0x22,0,0x37,3,...uleb(8*(n%64)),0x20,0,0x0b);
  const env=[3,101,110,118];
  return Uint8Array.from([0,97,115,109,1,0,0,0,...section(1,[1,0x60,4,0x7e,0x7e,0x7e,0x7e,1,0x7e]),
    ...section(2,[2,...env,6,109,101,109,111,114,121,2,3,0,0x80,0x80,4,...env,5,116,97,98,108,101,1,0x70,0,0]),
    ...section(3,[1,0]),...section(7,[1,1,102,0,0]),...section(10,[1,...uleb(code.length),...code])]);
}
let sets=0;
/** Regions of one test's own. V8 shares the code of equal modules, and with it the tier that it is in. */
function numbers(){
  const base=1000*++sets;
  return (n,ops)=>region(base+n,ops);
}
const memory=new WebAssembly.Memory({initial:64,maximum:65536,shared:true});
const env={env:{memory,table:new WebAssembly.Table({initial:1,element:'anyfunc'})}};
const run=({module,exportName})=>new WebAssembly.Instance(module,env).exports[exportName];
const CPU=65536n;
/** Result and memory effect of a real entry, from a fixed starting state. */
function effect(f){
  const page=new BigInt64Array(memory.buffer,Number(CPU),64);
  for(let i=0;i<64;i++)page[i]=BigInt(i*i+7);
  return [f(5n,CPU,0n,0n),...page].join();
}
const sameCode=(bytes,answer)=>assert.equal(effect(run(answer)),effect(run({module:new WebAssembly.Module(bytes),exportName:'f'})));
/** V8 leaves the modules that are compiled during `fn` in Liftoff code. */
async function withoutTurboFan(fn){
  v8.setFlagsFromString('--wasm-tiering-budget=2147483647');
  try{return await fn();}finally{v8.setFlagsFromString('--wasm-tiering-budget=13000000');}
}

// ---- The real jit-worker.mjs in a thread, on a file-backed OPFS ----------------------------------
const scratch=mkdtempSync(join(tmpdir(),'v29-host-'));
const threads=[],channels=[];
const {MessageChannel}=globalThis;
globalThis.MessageChannel=function(){const c=new MessageChannel();channels.push(c);return c;};
after(()=>{
  for(const t of threads)void t.terminate();
  for(const c of channels){c.port1.close();c.port2.close();}
  rmSync(scratch,{recursive:true,force:true});
});
// What a worker and its test share. HOLD: it stands still. SYNCS, CLOSED: fsyncs and closed files. SLOW: milliseconds
// that each compile takes longer. HANG: so many of the next compiles never end. CLOCK: how far its clock is ahead.
// WRITES, BIGGEST: writes to the two logs, and the longest one. SYNCED: writes before the last fsync. LOST: so many of
// the next answers cannot be sent.
const HOLD=0,SYNCS=1,CLOSED=2,SLOW=3,HANG=4,CLOCK=5,WRITES=6,BIGGEST=7,SYNCED=8,LOST=9;
let next=null;
globalThis.Worker=class{
  constructor(){
    this.stat=new Int32Array(new SharedArrayBuffer(40));
    this.thread=new Thread(`const {parentPort,workerData}=require('node:worker_threads');
      const fs=require('node:fs'),{basename,join}=require('node:path');
      globalThis.self=globalThis;
      const {log}=console;
      console.log=line=>{if(!line.includes('Liftoff prewarm'))log(line);};
      const {stat,disk,lz4,url}=workerData,{compile}=WebAssembly,now=performance.now.bind(performance),later=setTimeout;
      WebAssembly.compile=async bytes=>{
        if(Atomics.load(stat,${HANG})>0){Atomics.sub(stat,${HANG},1);return new Promise(()=>{});}
        const ms=Atomics.load(stat,${SLOW});
        if(ms)await new Promise(r=>later(r,ms));
        return compile(bytes);
      };
      const {postMessage}=MessagePort.prototype;
      MessagePort.prototype.postMessage=function(data,...more){
        if(Atomics.load(stat,${LOST})>0&&data?.t?.startsWith('compiled')){Atomics.sub(stat,${LOST},1);throw Error('DataCloneError');}
        return postMessage.call(this,data,...more);
      };
      performance.now=()=>now()+Atomics.load(stat,${CLOCK});
      globalThis.setTimeout=(fn,ms,...args)=>later(fn,ms===5000?150:ms,...args); // the limit for one compile
      function open(file){
        const fd=fs.openSync(file,fs.constants.O_RDWR|fs.constants.O_CREAT),isLog=file.includes('cache-s');
        return {
          getSize:()=>fs.fstatSync(fd).size,
          read:(b,{at})=>fs.readSync(fd,b,0,b.byteLength,at),
          write(b,{at}){
            if(isLog){
              Atomics.add(stat,${WRITES},1);
              Atomics.store(stat,${BIGGEST},Math.max(Atomics.load(stat,${BIGGEST}),b.byteLength));
            }
            return fs.writeSync(fd,b,0,b.byteLength,at);
          },
          truncate:n=>fs.ftruncateSync(fd,n),
          flush(){Atomics.add(stat,${SYNCS},1);Atomics.store(stat,${SYNCED},Atomics.load(stat,${WRITES}));},
          close(){fs.closeSync(fd);Atomics.add(stat,${CLOSED},1);},
        };
      }
      const folder=path=>({
        async getDirectoryHandle(name){fs.mkdirSync(join(path,name),{recursive:true});return folder(join(path,name));},
        getFileHandle:async name=>({createSyncAccessHandle:async()=>open(join(path,name))}),
      });
      Object.defineProperty(globalThis,'navigator',{value:disk?{storage:{getDirectory:async()=>folder(disk)}}:{}});
      globalThis.fetch=async u=>({ok:basename(u.pathname)==='lz4',arrayBuffer:async()=>fs.readFileSync(lz4)});
      import(url).then(()=>parentPort.on('message',data=>{
        if(data==='ping')return parentPort.postMessage('pong');
        if(data!=='hold')return self.onmessage({data});
        Atomics.store(stat,${HOLD},1);Atomics.wait(stat,${HOLD},1);
      }));`,{eval:true,workerData:{stat:this.stat,lz4:fileURLToPath(at('./lz4.wasm')),url:at('./jit-worker.mjs').href,disk:next.disk}});
    threads.push(this.thread);
    next.worker=this;
  }
  postMessage(data,transfer){this.thread.postMessage(data,transfer);}
  terminate(){return this.thread.terminate();}
};
const keyOf=bytes=>BigInt('0x'+createHash('sha1').update(bytes).digest('hex').slice(0,15)+'0');
let serial=0;
/** The options are those that worker.mjs passes to beginModules. */
async function machine({disk=null,live,...opts}={}){
  const main=await import(`./modules.mjs?v29main${++serial}`),made=next={disk};
  main.beginModules(16<<20,true,true,false,{asyncJit:true,asyncMinBytes:8,jitWorkers:1,proactiveCluster:false,bootSuperWaitMs:4,postSuperWaitMs:0,
    live:{pack:'0',packN:16,stableMs:150,pretier:false,calls:12000,budgetMs:4,dedup:true,...live},opfsJit:!!disk,engineDigest:disk?'engine-a':'',...opts});
  const {worker}=made,{stat}=worker,order=[];
  const m={main,stat,order,stats:()=>main.moduleStats(16),
    set:(what,value)=>Atomics.store(stat,what,value),get:what=>Atomics.load(stat,what),
    /** Resolves once the worker has handled everything posted to it so far. Its MessagePorts are not in that order. */
    sync(){return new Promise(resolve=>{worker.thread.once('message',resolve);worker.postMessage('ping');});},
    async ready(){await until('OPFS',()=>m.get(CLOSED)>0);await m.sync();},
    async settle(){main.notifyBootSettled();await m.sync();},
    async flush(){main.notifyOpfsFlush();await m.sync();},
    async close(){worker.postMessage({t:'close'});await m.sync();await worker.terminate();},
    /** Everything that `post` sends reaches the worker together. */
    async together(post){
      worker.postMessage('hold');
      await until('hold',()=>m.get(HOLD)===1);
      const answers=post();
      await sleep(20); // the messages need a moment to arrive
      m.set(HOLD,0);Atomics.notify(stat,HOLD);
      return Promise.all(answers);
    },
    /** A CPU that speaks the jit-worker's protocol itself. m.order lists the CPUs as they get their answers. */
    client(id){
      let init=null,slots=0;
      main.initWorker({postMessage:p=>{init=p;}},{cpu:id});
      const port=init.jitAsyncPorts[0],waiting=new Map(),stored=[];
      port.onmessage=({data})=>{
        if(data.t==='prewarm-batch'){if(!data.cluster)stored.push(...data.items);return;}
        for(const item of data.items??[data]){
          order.push(id);
          waiting.get(item.slot)?.({module:data.module,...item,t:data.t});
        }
      };
      return {id,stored,
        /** Request a region; resolves to the answer for its slot, with the time that took. */
        ask(bytes,extra){
          const slot=++slots,start=performance.now();
          port.postMessage({t:'compile',slot,gen:slot+7,key:keyOf(bytes),bytes:bytes.slice(),...extra});
          return new Promise(resolve=>waiting.set(slot,answer=>resolve({...answer,ms:performance.now()-start})));
        },
        use(bytes,uses=1){port.postMessage({t:'record',key:keyOf(bytes),bytes,uses});}};
    }};
  return m;
}
const store=()=>mkdtempSync(join(scratch,'opfs-'));
/** How many records jit-worker's two logs hold. */
function records(disk){
  return ['ui-cache-s0.bin','cache-s0.bin'].map(name=>{
    const b=readFileSync(join(disk,'tabphone-v10-jit-cache',name));
    let n=0;
    for(let p=0;p+28<=b.length&&p+28+b.readUInt32LE(p+20)<=b.length;p+=28+b.readUInt32LE(p+20))n++;
    return n;
  });
}
const V29=['tfActivePromoted','tfActiveMs','tfActivePreempted','fgPrioServed','bgDeferred','opfsWritesDeferred','opfsFlushCount'];

test('the new counters have room before the slot table',()=>{
  assert.ok(jitCounters.length*4<=liveHeader);
  assert.deepEqual(jitCounters.slice(-V29.length),V29);
});

// ---- 1. LAB_TF_ACTIVE_TIERUP ---------------------------------------------------------------------
test('off: a gesture keeps new code in Liftoff until it ends, and the idle loop promotes it then',async()=>{
  const own=numbers();
  const m=await machine({live:{pretier:true}}),a=m.client(5);
  await m.settle();
  m.main.setTouchActive(true);
  const code=(await Promise.all(range(0,8).map(n=>a.ask(own(n))))).map(run);
  await sleep(300);
  assert.ok(!code.some(isTurboFan));
  assert.equal(m.stats().turbofanPretierMs,0);
  m.main.setTouchActive(false,0);
  await until('the idle loop',()=>code.every(isTurboFan)&&m.stats().turbofanPretiered===8);
  const s=m.stats();
  assert.deepEqual(V29.slice(0,3).map(name=>s[name]),[0,0,0]);
});
for(const pretier of [false,true])test(`on: a gesture that never ends gets its code into TurboFan (pre-tier-up ${pretier?'on':'off'})`,async()=>{
  const own=numbers();
  const m=await machine({live:{pretier},tfActiveTierup:true}),a=m.client(5),daemon=m.client(12);
  await m.settle();
  m.main.setTouchActive(true);
  const bytes=range(0,24).map(n=>own(n)),answers=await Promise.all(bytes.map(b=>a.ask(b))),code=answers.map(run);
  const other=run(await daemon.ask(own(50)));
  await until('promotion',()=>code.every(isTurboFan));
  assert.ok(m.main.isTouchActive());
  assert.ok(!isTurboFan(other),'the code of a daemon can wait');
  answers.forEach((answer,i)=>sameCode(bytes[i],answer));
  await until('the counters',()=>m.stats().tfActivePromoted===24);
  const s=m.stats();
  assert.deepEqual([s.turbofanPretiered,s.tfHeld],[24,0]);
  assert.ok(s.tfActiveMs>0&&s.tfActiveMs<=s.turbofanPretierMs);
});
test('on: moving display content counts as a gesture as well, and a quiet phone does not',async()=>{
  const own=numbers();
  const m=await machine({tfActiveTierup:true}),a=m.client(5);
  await m.settle();
  const code=run(await a.ask(own(1)));
  await sleep(200);
  assert.equal(m.stats().tfActiveMs,0);
  Atomics.store(m.main.shared.touchActive,1,1);
  await until('promotion',()=>isTurboFan(code));
});
test('on: the code that is used most, on the most CPUs and for its size, goes first',async()=>{
  const own=numbers();
  const m=await machine({tfActiveTierup:true,tfActivePaceMs:40}),[a,b,c,d,daemon]=[2,5,8,11,12].map(m.client);
  await m.settle();
  // Of two that are equal the one used last wins, so each of these comes before those that it must beat.
  const hot=run(await a.ask(own(1)));
  a.use(own(1),64);
  const shared=run(await a.ask(own(2)));
  for(const cpu of [b,c,d])await cpu.ask(own(2));
  const often=run(await a.ask(own(3)));
  a.use(own(3),3);
  const once=run(await a.ask(own(4)));
  daemon.use(own(4),500); // no part of the gesture
  await daemon.ask(own(100));
  const large=run(await a.ask(own(5,1500)));
  const left=new Map(Object.entries({large,once,often,shared,hot})),order=[];
  m.main.setTouchActive(true);
  await until('all of them',()=>{
    for(const [name,f] of left)if(isTurboFan(f)){order.push(name);left.delete(name);}
    return !left.size;
  });
  assert.deepEqual(order,['hot','shared','often','once','large']);
});
test('on: the calls of each slice stay within the budget, and a pause follows it',async()=>{
  const own=numbers();
  const m=await machine({tfActiveTierup:true,tfActiveBudgetMs:.2,tfActivePaceMs:100}),a=m.client(5);
  await m.settle();
  const code=(await Promise.all(range(0,60).map(n=>a.ask(own(n,150))))).map(run);
  const start=performance.now();
  m.main.setTouchActive(true);
  await sleep(1200);
  const slices=(performance.now()-start)/100+1,ms=m.stats().tfActiveMs;
  // One call burst may begin within the budget and end after it.
  assert.ok(ms>0&&ms<slices*(.2+.5),`${ms} ms in ${slices.toFixed(1)} slices`);
  assert.ok(!code.every(isTurboFan));
});
test('on: a compile request stops the promotions until it is answered, and nothing holds the answer back',async()=>{
  const own=numbers();
  const m=await machine({tfActiveTierup:true}),a=m.client(5);
  await m.settle();
  const code=(await Promise.all(range(0,120).map(n=>a.ask(own(n))))).map(run);
  m.main.setTouchActive(true);
  await until('the first promotion',()=>m.stats().tfActivePromoted>0);
  m.set(SLOW,400);
  const wanted=a.ask(own(500));
  await sleep(60); // the step that was going on ends, and no other begins
  const before=m.stats();
  await sleep(200);
  const during=m.stats();
  assert.ok(before.tfActivePromoted<120);
  assert.deepEqual([during.tfActiveMs,during.tfActivePromoted],[before.tfActiveMs,before.tfActivePromoted]);
  assert.ok(during.tfActivePreempted>=1);
  const answer=await wanted;
  assert.ok(!answer.tfReady&&m.stats().tfHeld===0);
  m.set(SLOW,0);
  await until('the rest',()=>code.every(isTurboFan)&&isTurboFan(run(answer)));
});
test('on: installs take no longer while promotions have a lot to do',()=>withoutTurboFan(async()=>{
  const own=numbers();
  const median=async flags=>{
    const m=await machine(flags),a=m.client(5);
    await m.settle();
    m.main.setTouchActive(true);
    // V8 never promotes any of these, so that activeLoop always finds work.
    const from=flags.tfActiveTierup?500:0,ms=[];
    await Promise.all(range(from,from+150).map(n=>a.ask(own(n))));
    if(flags.tfActiveTierup)await until('promotions',()=>m.stats().tfActiveMs>0);
    const before=m.stats().tfActiveMs;
    for(const n of range(from+200,from+260)){
      ms.push((await a.ask(own(n))).ms);
      await sleep(9); // the next slice begins
    }
    assert.equal(m.stats().tfActiveMs>before,!!flags.tfActiveTierup);
    assert.equal(m.stats().tfHeld,0);
    return ms.sort((x,y)=>x-y)[30];
  };
  const off=await median({}),on=await median({tfActiveTierup:true});
  console.log(`  median time to install: ${off.toFixed(2)} ms without, ${on.toFixed(2)} ms with`);
  assert.ok(on<off+4,`${off} -> ${on} ms`);
}));
test('on: regions stored in OPFS are promoted when a gesture uses them',async()=>{
  const own=numbers(),disk=store();
  const first=await machine({disk}),a=first.client(5);
  await first.ready();
  await first.settle();
  await Promise.all(range(0,6).map(n=>a.ask(own(n))));
  await first.close();
  const m=await machine({disk,tfActiveTierup:true}),b=m.client(5);
  await until('the stored regions',()=>b.stored.length===6);
  await m.settle();
  m.main.setTouchActive(true);
  const used=b.stored.find(r=>r.key===keyOf(own(2)));
  b.use(own(2));
  await until('promotion',()=>isTurboFan(run(used)));
  assert.ok(!isTurboFan(run(b.stored.find(r=>r.key===keyOf(own(3))))));
});

// ---- 2. LAB_JIT_FG_PRIO --------------------------------------------------------------------------
/** What modules.mjs sends for a region that each of the CPUs compiles. */
async function requests(opts){
  const m=await machine(opts),sent=[];
  for(const id of range(0,16)){
    const mods=await import(`./modules.mjs?v29cpu${++serial}`),port={postMessage:data=>sent.push(data)};
    mods.monitor(m.main.shared,id,null,port);
    mods.attachAsyncInstaller(()=>true);
    assert.equal(mods.compileOrDefer(numbers()(id),true,1,1),null);
  }
  return sent.filter(({t})=>t==='compile');
}
test('off: requests and lanes are those of v28. on: CPU 0 and the UI CPUs are the foreground',async()=>{
  assert.ok((await requests({})).every(r=>!('fg' in r)));
  assert.deepEqual((await requests({fgPrio:true})).flatMap((r,id)=>r.fg?[id]:[]),[0,...range(2,12)]);
});
/** 40 requests of daemons reach the worker before 12 of the UI and one of CPU 0. */
async function burst(flags){
  const own=numbers();
  const m=await machine(flags),[b,d,e,ui,cpu0]=[1,12,15,5,0].map(m.client); // their messages arrive in this order
  await m.settle();
  await ui.ask(own(900));
  m.set(SLOW,15);
  m.order.length=0;
  const bytes=range(0,53).map(n=>own(n));
  const answers=await m.together(()=>bytes.map((code,n)=>(n<40?[b,d,e][n%3]:n<52?ui:cpu0).ask(code)));
  answers.forEach((answer,n)=>{assert.match(answer.t,/^compiled/);sameCode(bytes[n],answer);});
  return m;
}
test('on: in a burst every foreground request is answered before the background, which loses none',async()=>{
  const off=await burst({}),on=await burst({fgPrio:true});
  assert.deepEqual([off.stats().fgPrioServed,off.stats().bgDeferred],[0,0]);
  assert.deepEqual([on.order.length,off.order.length],[53,53]);
  assert.ok(on.order.slice(0,13).every(id=>id===0||id===5),on.order.join());
  assert.ok(on.stats().fgPrioServed>0&&on.stats().bgDeferred>0);
});
test('on: without super-modules the foreground goes first as well',async()=>{
  const m=await burst({fgPrio:true,superMerge:false});
  // Requests that arrived before any of the foreground may already run then.
  const last=Math.max(m.order.lastIndexOf(0),m.order.lastIndexOf(5));
  assert.ok(last<13+8,m.order.join());
});
test('on: a foreground that never stops does not starve the background',async()=>{
  const own=numbers();
  const m=await machine({fgPrio:true}),ui=m.client(5),daemon=m.client(12);
  await m.settle();
  m.set(SLOW,20);
  let n=100,done=false;
  // Two at a time, so that there is always one.
  const stream=[0,1].map(async()=>{while(!done)await ui.ask(own(n++));});
  await sleep(100);
  const waits=[];
  for(const i of range(0,4))waits.push((await daemon.ask(own(i))).ms);
  done=true;
  await Promise.all(stream);
  assert.ok(waits.every(ms=>ms<1000),waits.join());
  assert.ok(m.stats().bgDeferred>0);
});
test('on: a UI CPU that wants what a daemon is waiting for does not wait with it',async()=>{
  const own=numbers();
  const m=await machine({fgPrio:true}),daemon=m.client(12),ui=m.client(5);
  await m.settle();
  m.set(SLOW,40);
  const answers=await m.together(()=>[...range(0,20).map(n=>daemon.ask(own(n))),ui.ask(own(19))]);
  assert.ok(answers.every(r=>r.t.startsWith('compiled')));
  assert.equal(m.order[0],5);
});
test('on: a compile that never ends is refused, and gives back the only place there is',async()=>{
  const own=numbers();
  const m=await machine({fgPrio:true,maxConcurrentHiPost:1}),ui=m.client(5),daemon=m.client(12);
  await m.settle();
  m.set(HANG,1);
  const stuck=ui.ask(own(1));
  await until('the hang',()=>m.get(HANG)===0);
  const behind=ui.ask(own(2)),other=daemon.ask(own(3));
  assert.equal((await stuck).t,'compile-error');
  assert.deepEqual([(await behind).t,(await other).t],['compiled','compiled']);
  sameCode(own(1),await ui.ask(own(1))); // and the region can be compiled later
  // A super-module that hangs costs none of its regions.
  m.set(HANG,1);
  const pack=await m.together(()=>range(10,26).map(n=>daemon.ask(own(n))));
  assert.ok(pack.every(r=>r.t.startsWith('compiled')),pack.map(r=>r.t).join());
});

test('on: an answer that cannot be sent becomes a refusal, alone and from a super-module',async()=>{
  const own=numbers();
  const m=await machine({fgPrio:true}),ui=m.client(5),daemon=m.client(12);
  await m.settle();
  m.set(LOST,1);
  assert.equal((await ui.ask(own(1))).t,'compile-error');
  m.set(LOST,1);
  assert.ok((await m.together(()=>range(10,26).map(n=>daemon.ask(own(n))))).every(r=>r.t==='compile-error'));
  sameCode(own(1),await ui.ask(own(1)));
});

// ---- 3. LAB_OPFS_FG_DEFER ------------------------------------------------------------------------
/** What boot compiled is due 250 ms after the phone has settled, and a finger is down. */
async function dragging(flags,count=40,ops=40){
  const own=numbers(),disk=store();
  const m=await machine({disk,...flags}),a=m.client(5);
  await m.ready();
  await Promise.all(range(0,count).map(n=>a.ask(own(n,ops))));
  m.main.setTouchActive(true);
  await m.settle();
  return Object.assign(m,{own,disk,ui:a});
}
test('off: a drag does not stop the writes',async()=>{
  const m=await dragging({});
  await until('the boot queue',()=>records(m.disk)[1]===40);
  assert.ok(m.main.isTouchActive());
  assert.equal(m.stats().opfsWritesDeferred,0);
});
test('on: nothing is written during a drag, and all of it is on disk soon after',async()=>{
  const m=await dragging({opfsFgDefer:true}),syncs=m.get(SYNCS);
  await sleep(1000);
  assert.deepEqual([m.get(WRITES),m.get(SYNCS)],[0,syncs]);
  assert.ok(m.stats().opfsWritesDeferred>=1);
  m.main.setTouchActive(false,0);
  await until('the write and its fsync',()=>records(m.disk)[1]===40&&m.get(SYNCS)>syncs,3000);
  assert.equal(m.get(SYNCED),m.get(WRITES));
  assert.ok(m.stats().opfsFlushCount>0);
  // A few regions are less than what v28 calls fsync for, but this may be the only calm moment for long.
  const flushed=m.stats().opfsFlushCount;
  await m.ui.ask(m.own(700));
  await until('one region',()=>records(m.disk)[0]===1&&m.stats().opfsFlushCount>flushed,6000);
});
test('on: a compile that is still running defers writes too, and an explicit flush does not wait for it',async()=>{
  const own=numbers(),disk=store();
  const m=await machine({disk,opfsFgDefer:true}),a=m.client(5);
  await m.ready();
  await Promise.all(range(0,40).map(n=>a.ask(own(n))));
  m.set(HANG,1);
  void a.ask(own(100));
  await until('the hang',()=>m.get(HANG)===0);
  await m.settle();
  await until('a deferral',()=>m.stats().opfsWritesDeferred>0);
  assert.equal(m.get(WRITES),0);
  await m.flush();
  assert.equal(records(disk)[1],40);
  assert.ok(m.get(WRITES)>0&&m.get(SYNCED)===m.get(WRITES));
});
test('on: closing the page in the middle of a drag loses nothing',async()=>{
  const m=await dragging({opfsFgDefer:true}),{own,disk,ui}=m;
  await Promise.all(range(200,230).map(n=>ui.ask(own(n))));
  await m.close();
  assert.deepEqual(records(disk),[30,40]);
  assert.equal(m.get(SYNCED),m.get(WRITES));
  const again=await machine({disk,opfsFgDefer:true});
  await until('the restart',()=>again.stats().opfsLoadedUnique===70);
});
test('on: a drag of 15 seconds gets one small write, and then the next one',async()=>{
  const m=await dragging({opfsFgDefer:true},60,900);
  await until('a deferral',()=>m.stats().opfsWritesDeferred>0);
  for(const n of [1,2]){
    m.set(CLOCK,15000*n);
    await until(`write ${n}`,()=>m.get(WRITES)===n,3000);
    await sleep(700);
    assert.equal(m.get(WRITES),n);
  }
  const [,stored]=records(m.disk);
  assert.ok(stored>=2&&stored<60,String(stored));
  assert.ok(m.get(BIGGEST)<=64*1024);
  assert.ok(m.main.isTouchActive());
  await m.flush();
  assert.equal(records(m.disk)[1],60);
});
test('on: more than 4 MiB of new regions are written bit by bit, without an fsync',async()=>{
  const m=await dragging({opfsFgDefer:true},80,3900);
  assert.ok(m.own(0,3900).length*80>4.2*2**20&&m.own(79,3900).length<=64*1024); // larger ones are never stored
  const syncs=m.get(SYNCS);
  await until('two writes',()=>m.get(WRITES)>=2,5000);
  assert.ok(m.main.isTouchActive()&&m.get(BIGGEST)<=64*1024);
  assert.equal(m.get(SYNCS),syncs);
  assert.ok(m.stats().opfsBytesWritten>0);
});

// ---- 4. LAB_IO_DEMAND_FIRST ----------------------------------------------------------------------
const KB=1024,BIG=128*KB,PAGE=4096;
/** A disk of its own and a pool on it. `work` is what its io-workers would do. */
function pool(options={},{size=32*BIG,cacheBlocks=256}={}){
  const img=new Uint8Array(size);
  for(let i=0;i<size;i+=512){img[i]=i>>>9;img[i+1]=i>>>17;}
  const file={size,slice:(a,b)=>img.subarray(a,b)},stats={};
  let direct=0; // reads that block CPU 0
  const disks=new LocalDisks([null,file,file],b=>{direct++;return b.slice();},cacheBlocks);
  const io=createIoPool(disks,stats,{workers:4,...options,workerFactory:()=>({postMessage(){},terminate(){}})});
  const devices=[null,...[1,2].map(id=>{const d=block(disks,id,size);io.wrapDevice(d,id);return d;})];
  const base=s=>IO_SLOT_BASE+s*IO_SLOT_STRIDE;
  const word=(s,i)=>io.ctrl[base(s)+i];
  const queued=()=>range(0,IO_SLOTS).filter(s=>Atomics.load(io.ctrl,base(s))===IO_STATE_QUEUED);
  io.attachKernel({block:{},poller:null});
  return {io,img,disks,stats,devices,direct:()=>direct,
    /** The reads that wait for a worker, in the order in which io-worker.mjs takes them: [chunk, KiB]. */
    waiting:()=>queued().map(s=>[(word(s,2)>>>0)/BIG,(word(s,4)>>>0)/KB]),
    /** Let the workers do the next n reads, and the kernel see the results. */
    work(n=Infinity,fail=false){
      const mine=queued().slice(0,n);
      for(const s of mine){
        assert.equal(Atomics.compareExchange(io.ctrl,base(s),IO_STATE_QUEUED,IO_STATE_BUSY),IO_STATE_QUEUED);
        const from=word(s,2)>>>0,len=word(s,4)>>>0;
        io.bounce.set(img.subarray(from,from+len),IO_DATA_OFF+s*IO_SLOT_BYTES);
        io.ctrl[base(s)+5]=fail?0:len;
        Atomics.store(io.ctrl,base(s),fail?IO_STATE_ERROR:IO_STATE_DONE);
      }
      io.drain();
      return mine.length;
    },
    /** Read as the guest does. `status` is null until the read ends, which calls `done`. */
    read(offset,len=BIG,id=2,done=()=>{}){
      const data=new Uint8Array(len),r={status:null,data,right:()=>r.status===0&&!Buffer.compare(data,img.subarray(offset,offset+len))};
      const token=devices[id].read(offset,[data]),complete=status=>{r.status=status;done(r);};
      if(token)token.complete=complete;
      else complete(0);
      return r;
    }};
}
/** Make the pool expect that a stream goes on at this chunk: its next read there comes with read-ahead. */
function stream(p,chunk){
  p.read((chunk-1)*BIG);
  p.work();
}
test('off: read-ahead travels with the read that caused it, and a full pool reads at once',()=>{
  const p=pool();
  stream(p,1);
  p.read(BIG);
  assert.deepEqual(p.waiting(),[[1,256]]);
  p.work();
  assert.ok(p.read(2*BIG).right());
  const slow=pool({},{size:80*BIG});
  for(const i of range(0,33))slow.read(2*i*BIG,PAGE);
  assert.deepEqual([slow.waiting().length,slow.direct()],[32,1]);
  for(const s of [p.stats,slow.stats])for(const name of ['ioDemandFirstHits','ioSpecDeferred','ioSpecDropped'])assert.ok(!(name in s),name);
});
test('on: a read gets a worker for itself, its read-ahead another, and the guest does not wait for that',()=>{
  const p=pool({demandFirst:true});
  stream(p,1);
  const r=p.read(BIG);
  assert.deepEqual(p.waiting(),[[1,128],[2,128]]);
  p.work(1);
  assert.ok(r.right());
  // The stream reaches a chunk that is being read ahead: it joins that read.
  const joined=p.read(2*BIG);
  assert.equal(joined.status,null);
  assert.deepEqual(p.waiting(),[[2,128]]);
  p.work();
  assert.ok(joined.right());
  assert.deepEqual([p.stats.poolJoined,p.stats.prefetched,p.direct()],[1,1,0]);
  // It goes on to grow, up to 1 MiB with the read itself.
  const next=p.read(3*BIG);
  assert.deepEqual(p.waiting(),[[3,128],[4,384]]);
  p.work();
  assert.ok(next.right()&&p.read(6*BIG).right());
  assert.equal(p.stats.bigReads,5);
});
test('on: read-ahead leaves a worker free, waits while reads need them all, and its oldest is dropped',()=>{
  const p=pool({demandFirst:true},{size:256*BIG});
  for(const i of range(0,16))stream(p,1+8*i);
  assert.deepEqual(p.waiting(),[]);
  const reads=[p.read(BIG)];
  assert.deepEqual(p.waiting(),[[1,128],[2,128]]);
  reads.push(p.read(9*BIG)); // three of four workers are busy now
  assert.deepEqual(p.waiting().map(([chunk])=>chunk),[1,2,9]);
  assert.equal(p.stats.ioSpecDeferred,1);
  for(const i of range(2,16))reads.push(p.read((1+8*i)*BIG));
  // All 16 reads are with the workers, and the only read-ahead is the one that began when they were idle.
  assert.deepEqual(p.waiting().map(([chunk])=>chunk),[1,2,...range(1,16).map(i=>1+8*i)]);
  assert.deepEqual([p.stats.ioSpecDeferred,p.stats.ioSpecDropped,p.stats.ioDemandFirstHits],[15,7,15]);
  // It begins again once the reads leave workers free, never on more than three, and not for what got dropped.
  p.work(14);
  assert.ok(reads.slice(0,13).every(r=>r.right()));
  const seen=[];
  while(p.waiting().length){
    assert.ok(p.waiting().length<=3);
    seen.push(...p.waiting().map(([chunk])=>chunk));
    p.work();
  }
  assert.ok(reads.every(r=>r.right()));
  assert.deepEqual(seen.filter(chunk=>chunk%8===2),range(8,16).map(i=>2+8*i));
});
test('on: read-ahead that the guest overtakes is not read twice',()=>{
  const p=pool({demandFirst:true},{size:256*BIG});
  for(const i of range(0,4))stream(p,1+8*i);
  const reads=range(1,4).map(i=>p.read((1+8*i)*BIG)); // the read-ahead of the first runs, that of the others waits
  reads.push(p.read(18*BIG),p.read(26*BIG)); // which is just that
  const chunks=[];
  while(p.waiting().length){
    for(const [chunk,size] of p.waiting())chunks.push(...range(chunk,chunk+size/128));
    p.work();
  }
  assert.ok(reads.every(r=>r.right()));
  assert.equal(new Set(chunks).size,chunks.length,chunks.join());
  // Where it is overtaken only in part, the rest is still worth reading.
  const q=pool({demandFirst:true},{size:256*BIG});
  stream(q,1);
  q.read(BIG);
  q.work();
  const busy=[q.read(100*BIG),q.read(120*BIG)],rest=[q.read(3*BIG),q.read(4*BIG)];
  assert.deepEqual(q.waiting().map(([chunk])=>chunk),[100,120,3,4]);
  q.work();
  assert.ok([...busy,...rest].every(r=>r.right()));
  assert.deepEqual(q.waiting(),[[5,256],[7,640]]); // of the first read, and then what the second one adds
});
test('on: more reads than slots wait for one, in their order, and none blocks CPU 0',()=>{
  const p=pool({demandFirst:true},{size:256*BIG});
  const reads=range(0,50).map(i=>p.read(4*i*BIG,PAGE));
  assert.equal(p.waiting().length,32);
  const joined=p.read(4*49*BIG+PAGE,PAGE); // one that has no slot yet can be joined
  const large=p.read(210*BIG,4*BIG); // a sequential one waits like the others
  p.work(10);
  assert.ok(reads.slice(0,10).every(r=>r.right())&&reads[10].status===null);
  assert.deepEqual(p.waiting().map(([chunk])=>chunk).sort((a,b)=>a-b),range(10,42).map(i=>4*i));
  while(p.work());
  assert.ok([...reads,joined,large].every(r=>r.right()));
  assert.deepEqual([p.direct(),p.stats.smallReads],[0,50]);
});
test('on: with one worker, read-ahead waits until there is nothing else',()=>{
  const p=pool({demandFirst:true,workers:1});
  stream(p,1);
  const r=p.read(BIG);
  assert.deepEqual(p.waiting(),[[1,128]]);
  p.work();
  assert.ok(r.right());
  assert.deepEqual(p.waiting(),[[2,128]]);
});
test('on: the boot manifest comes after the reads and after their read-ahead',()=>{
  const bootManifest={loadedChunks:range(40,60).map(chunk=>[1,2*chunk]),isRecording:()=>false,record(){},notePrefetched(){},noteHit(){}};
  const p=pool({demandFirst:true,bootManifest},{size:256*BIG});
  assert.deepEqual(p.waiting().map(([chunk])=>chunk),[80,82,84]);
  const r=p.read(0);
  assert.equal(p.waiting().length,4);
  p.work(1); // one place is free again, but the read has the third worker
  assert.deepEqual(p.waiting().map(([chunk])=>chunk).sort((a,b)=>a-b),[0,82,84]);
  while(p.work())assert.ok(p.waiting().length<=3);
  assert.ok(r.right());
  assert.equal(p.stats.manifestPrefetched,20);
  const off=pool({bootManifest},{size:256*BIG});
  assert.equal(off.waiting().length,4,'off: as many as v28 starts at once');
});
test('on: a failed read reports EIO, and the ones behind it go on',()=>{
  const p=pool({demandFirst:true},{size:256*BIG});
  const reads=range(0,34).map(i=>p.read(4*i*BIG,PAGE));
  p.work(32,true);
  assert.ok(reads.slice(0,32).every(r=>r.status===-5)&&reads[32].status===null);
  p.work();
  assert.ok(reads[32].right()&&reads[33].right());
  const again=p.read(0,PAGE);
  p.work();
  assert.ok(again.right());
});
for(const demandFirst of [false,true])test(`${demandFirst?'on':'off'}: every read returns what the disk holds, with writes in between`,()=>{
  let raced=0;
  for(const seed of range(1,9)){
    let state=seed;
    const random=n=>{state=Math.imul(state^state>>>15,2246822519)+0x9e3779b9|0;state^=state>>>13;return (state>>>0)%n;};
    const p=pool({demandFirst,workers:1+seed%4,adaptive:seed%3>0},{size:48*BIG,cacheBlocks:seed%2?16:256});
    const now=p.img.slice();
    let pos=0,open=0;
    for(let i=0;i<500;i++){
      if(random(10)===0){
        const at=random(48*32)*PAGE,data=new Uint8Array(PAGE).fill(i);
        p.devices[2].write(at,[data]);
        now.set(data,at);
        continue;
      }
      const id=1+random(2),flows=random(2),len=(flows?[32,128,256,512][random(4)]:[4,8,64][random(3)])*KB;
      const offset=flows?pos:random(47*32)*PAGE;
      if(flows)pos=(pos+len)%(40*BIG);
      open++;
      p.read(offset,len,id,({status,data})=>{
        open--;
        assert.equal(status,0);
        for(let at=0;at<len;at+=PAGE){
          const page=data.subarray(at,at+PAGE),same=disk=>!Buffer.compare(page,disk.subarray(offset+at,offset+at+PAGE));
          if(same(id===2?now:p.img))continue;
          // Written while the read was on its way. The old page is as valid, and what v28 mostly returns.
          assert.ok(!demandFirst&&same(p.img),`seed ${seed}, read ${i}, page ${(offset+at)/PAGE}`);
          raced++;
        }
      });
      if(random(seed%2?20:2)===0)p.work(1+random(6));
    }
    while(p.work());
    assert.equal(open,0);
    if(demandFirst)assert.ok(p.stats.ioDemandFirstHits>0);
  }
  assert.equal(raced>0,!demandFirst);
});

// ---- 5. LAB_SNAPSHOT_ONECOPY, and how the flags get to where they work ---------------------------
const source=readFileSync(at('./worker.mjs'),'utf8');
/**
 * worker.mjs restores a saved session with stand-ins for the SDK, the GPU and the disks. Its kernel copies the
 * snapshot's memory and keeps the options for as long as it runs, as the pinned SDK does.
 */
async function restored(flags={}){
  const events=[],kernels=[],pools=[],closed=[],self={addEventListener(){}},file={size:PAGE,slice:()=>Uint8Array.of(0x53,0xef).buffer};
  const gpu={gpu:{lost:new Promise(()=>{}),addEventListener(){}},link:{},displayWaits:new Map(),inputStats:{}};
  const asset=new Uint8Array(4),cache=async()=>({flush(){}}),push=()=>{};
  push.idle=()=>true;
  const snapshot=fill=>({cpus:16,memory:new Uint8Array(1<<20).fill(fill),input:Uint8Array.of(fill),disks:[]});
  const env={performance,self,TextDecoder,FileReaderSync:class{readAsArrayBuffer(b){return b;}},
    setTimeout:()=>0,clearTimeout(){},setInterval(){},postMessage:e=>events.push(e),selectHostProfile,checkGuestVm,
    LAB_TIMELINE:false,LAB_CPUS:16,LAB_SYSTEM_MIB:3840,LAB_IO_POOL:true,LAB_TELEMETRY:false,LAB_ADAPTIVE_IO:true,LAB_READ_AHEAD:false,
    LAB_ROWS:false,LAB_GPU_RESIDENT:true,LAB_BATCH:true,LAB_MODULE_KIB:0,LAB_SHARE:false,LAB_WORDS:false,LAB_PHASE:false,
    LAB_OPFS_JIT:true,LAB_POOL:false,LAB_OPFS_SHADERS:true,LAB_OPFS_PIPELINES:true,LAB_RELAY:false,LAB_KW_COUNTERS:false,
    LAB_PROFILE:false,LAB_ACTIVITY:false,LAB_SMP_BUILD:true,LAB_ASYNC:false,
    LocalDisks:class{transfer(){}},setupMetalDisk:async()=>gpu,astcDecoder(){},gpuAstcDecoder(){},prewarmYCbCr(){},
    openOpfsShaderCache:cache,openOpfsPipelineCache:cache,setShaderCache(){},setPipelineCache(){},hashBytes:()=>'',
    moduleState:{},isTouchActive:()=>false,beginModules(...args){env.opts=args[4];},jitModules:{},ipaScript:'',
    createInstaller:()=>({busy:false}),block(){},createIoPool(disks,stats,opts){pools.push(opts);return {wrapDevice(){}};},attachIoPoolPoller(){},
    async createKernel(opts){
      if(env.refuse)throw Error('refused');
      const k={opts,ram:opts.restore.memory.slice(),input:opts.restore.input.slice()};
      kernels.push(k);
      return {memoryMiB:3840,stats:()=>({cpus:16}),exited:new Promise(()=>{}),kernel:k};
    },
    loadOpfsCheckpoint:async()=>({cpus:16,memoryMiB:3840,diskStates:[{},{},{}],snapshot:snapshot(1)}),
    async connect(current,device,emit,ready){device.display={};ready(push);},
    checkpoint:async()=>snapshot(2),closeCheckpointPool(){closed.push(kernels.length);},...flags};
  vm.runInNewContext(source.slice(source.indexOf('const reader=')),env);
  await env.start({files:[null,file,file],system:true,backend:'unkernel',rounds:1,resumeSaved:true,
    binaries:{ikernel:asset,probe:asset,kwbox:asset,kernel:asset}});
  const errors=()=>events.filter(e=>e.type==='error');
  assert.deepEqual(errors(),[]);
  return {env,kernels,pools,closed,errors,send:data=>self.onmessage({data:{...data,type:'input'}})};
}
test('off: a restored kernel keeps its snapshot, as in v28',async()=>{
  for(const flags of [{},{LAB_SNAPSHOT_ONECOPY:false}]){
    const r=await restored(flags);
    assert.equal(r.kernels[0].opts.restore.memory.length,1<<20);
    assert.deepEqual(r.closed,[]);
  }
});
test('on: the snapshot is released once the kernel has copied it, after Instant Boot and after a resume in the page',async()=>{
  const r=await restored({LAB_SNAPSHOT_ONECOPY:true});
  await r.send({checkpoint:'save'});
  assert.deepEqual(r.closed,[1,1],'after the restore, and as always after a save');
  await r.send({checkpoint:'resume'});
  assert.deepEqual(r.errors(),[]);
  assert.deepEqual(r.closed,[1,1,2]);
  r.kernels.forEach(({opts:{restore},ram,input},i)=>{
    // The SDK asks later whether this machine was restored.
    assert.deepEqual([restore.memory,restore.input,restore.gpu,restore.cpus],[null,null,null,16]);
    assert.ok(ram.every(b=>b===i+1)&&input[0]===i+1,'what was restored stays');
  });
});
test('on: a restore that fails keeps the only copy there is',async()=>{
  const r=await restored({LAB_SNAPSHOT_ONECOPY:true});
  let saved;
  r.env.checkpoint=async()=>saved={cpus:16,memory:new Uint8Array(1<<20).fill(2),input:Uint8Array.of(2)};
  await r.send({checkpoint:'save'});
  r.env.refuse=true;
  await r.send({checkpoint:'resume'});
  assert.equal(r.errors().length,1);
  assert.equal(saved.memory.length,1<<20);
});
test('on: V8 can reclaim the memory while the kernel still runs',async()=>{
  const alive=async flags=>{
    let ref;
    const r=await restored({...flags,loadOpfsCheckpoint:async()=>{
      const memory=new Uint8Array(new SharedArrayBuffer(64<<20));
      ref=new WeakRef(memory.buffer);
      return {cpus:16,memoryMiB:3840,diskStates:[{},{},{}],snapshot:{memory,input:new Uint8Array(0)}};
    }});
    for(let i=0;i<20&&ref.deref();i++){await sleep(5);gc();}
    assert.equal(r.kernels.length,1);
    return !!ref.deref();
  };
  assert.deepEqual([await alive({}),await alive({LAB_SNAPSHOT_ONECOPY:true})],[true,false]);
});
/** The value that server.mjs defines for a flag, with these environment variables. */
const server=readFileSync(at('./server.mjs'),'utf8');
function defined(name,vars={}){
  const lines=server.split('\n').filter(line=>line.trim().startsWith(name+':'));
  assert.equal(lines.length,1,name);
  return new Function('process',`return ${lines[0].trim().slice(name.length+1).replace(/,$/,'')}`)({env:vars});
}
const FLAGS=['LAB_TF_ACTIVE_TIERUP','LAB_JIT_FG_PRIO','LAB_OPFS_FG_DEFER','LAB_IO_DEMAND_FIRST','LAB_SNAPSHOT_ONECOPY'];
test('server.mjs leaves every flag off, and turns each one on by itself',()=>{
  for(const name of FLAGS)assert.deepEqual([{},{[name]:'0'},{[name]:'1'}].map(vars=>defined(name,vars)),['false','false','true'],name);
  assert.deepEqual([defined('LAB_TF_ACTIVE_BUDGET_MS'),defined('LAB_TF_ACTIVE_PACE_MS')],['3','8']);
  assert.equal(defined('LAB_TF_ACTIVE_BUDGET_MS',{LAB_TF_ACTIVE_BUDGET_MS:'1.5'}),'1.5');
});
test('worker.mjs passes each flag on, and modules.mjs hands it to the jit-worker',async()=>{
  const passed=({env:{opts},pools})=>[opts.tfActiveTierup,opts.fgPrio,opts.opfsFgDefer,pools[0].demandFirst];
  assert.deepEqual(passed(await restored()),[false,false,false,false]);
  for(const [i,name] of FLAGS.slice(0,4).entries())
    assert.deepEqual(passed(await restored({[name]:true})),range(0,4).map(n=>n===i));
  const {env:{opts}}=await restored({LAB_TF_ACTIVE_BUDGET_MS:1.5,LAB_TF_ACTIVE_PACE_MS:20});
  assert.deepEqual([opts.tfActiveBudgetMs,opts.tfActivePaceMs],[1.5,20]);
  /** The first message to a jit-worker. */
  const init=async more=>{
    const {Worker}=globalThis,sent=[];
    globalThis.Worker=class{postMessage(data){sent.push(data);}terminate(){}};
    try{
      const mods=await import(`./modules.mjs?v29init${++serial}`);
      mods.beginModules(1<<20,true,true,false,{asyncJit:true,opfsJit:true,jitWorkers:1,live:{pack:'0'},...more});
    }finally{globalThis.Worker=Worker;}
    const [{live,fgPrio,opfsFgDefer}]=sent;
    return [live.tfActiveTierup,live.tfActiveBudgetMs,live.tfActivePaceMs,fgPrio,opfsFgDefer];
  };
  assert.deepEqual(await init({}),[false,3,8,false,false]);
  assert.deepEqual(await init({tfActiveTierup:true,tfActiveBudgetMs:1.5,tfActivePaceMs:20,fgPrio:true,opfsFgDefer:true}),[true,1.5,20,true,true]);
});
