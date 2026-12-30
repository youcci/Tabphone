// SPDX-License-Identifier: AGPL-3.0-only
// Tabphone v31 host & Metal suite:
//   1. Input-vs-vsync phase steering (LAB_TOUCH_PHASE_STEER)
//   2. Cross-version OPFS JIT descriptor migration (LAB_JIT_SEED_MIGRATE)
//   3. WebGPU opaque full-screen overdraw culling (LAB_METAL_OVERDRAW_CULL)
//   4. v31 host/relay wiring (LAB_IKERNEL_V31, LAB_ENGINE=v31, LAB_LEAN, LAB_JETSAM)
// Node-only, zero skips, no browser or guest disks required.
//   node --test test-v31-host.mjs
import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {Worker as Thread} from 'node:worker_threads';
import {createMultiTouchBridge,mapScreenPoint} from './device-bridges.mjs';
import {checkGuestVm,selectHostProfile} from './host-scaling.mjs';
import {jitCounters,liveHeader} from './modules.mjs';
import {MetalCommands} from '../app/metal-commands.mjs';
import {MetalLink} from '../app/guest-metal.mjs';
import {cullOverdraw,quadCoversTarget} from '../app/metal-render.mjs';

const at=path=>new URL(path,import.meta.url);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(what,done,ms=15000){
  const end=performance.now()+ms;
  while(!done()){
    if(performance.now()>end)throw Error('timed out: '+what);
    await sleep(2);
  }
}

// ============================================================================
// 1. Input-vs-Vsync Phase Steering (LAB_TOUCH_PHASE_STEER)
// ============================================================================
function clock(){
  const timers=new Map();
  let time=0,id=0;
  return {
    performance:{now:()=>time},
    setTimeout(fn,ms){timers.set(++id,{fn,at:time+ms});return id;},
    clearTimeout(id){timers.delete(id);},
    setTime(t){time=t;},
    advance(ms,blocked=false){
      const end=time+ms;
      while(!blocked){
        const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
        if(!next||next[1].at>end)break;
        timers.delete(next[0]);
        time=Math.max(time,next[1].at);
        next[1].fn();
      }
      time=end;
    },
    timers,
  };
}

const uiSrc=readFileSync(at('./ui.mjs'),'utf8');
function panel(flags={}){
  const handlers={},posted=[],time=clock();
  const addEventListener=(name,fn)=>{handlers[name]=fn;};
  const canvas={addEventListener,setPointerCapture(){},getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})};
  const control=e=>posted.push({...structuredClone(e),_atNow:time.performance.now()});
  const env={...time,...flags,canvas,control,cacheControl:control,createMultiTouchBridge,mapScreenPoint,
    screenOrient:1,LAB_STAMPS:true,eventTime:e=>e.timeStamp,$:()=>canvas,releaseHeldKeys(){},
    window:{addEventListener},document:{addEventListener,hidden:false},pointer:null};
  vm.runInNewContext(uiSrc.slice(uiSrc.indexOf('function coalesceInput('),uiSrc.indexOf('function showTable('))+'\nsend=orderedInput;',env);
  const pointer=(name,x,y,atTs)=>handlers['pointer'+name]({pointerId:1,clientX:x,clientY:y,timeStamp:atTs});
  return {...time,posted,pointer,env,handlers,input:env.send};
}

test('LAB_TOUCH_PHASE_STEER=0 (default): noteBeat never delays moves inside the 10%..60% zone',()=>{
  for(const flags of [{},{LAB_TOUCH_PHASE_STEER:'0',LAB_REFRESH_HZ:60},{LAB_TOUCH_PHASE_STEER:false,LAB_REFRESH:60}]){
    const p=panel(flags);
    p.setTime(100);
    p.input.noteBeat(100);
    p.pointer('down',10,20,100);
    p.setTime(105); // 30% of 16.67ms period -> inside dead zone
    p.pointer('move',15,20,105);
    assert.equal(p.posted.length,2,'first move emits immediately when steering is off');
    assert.equal(p.posted[1]._atNow,105);
    assert.equal(p.timers.size,0);
  }
});

test('LAB_TOUCH_PHASE_STEER=1 steers moves inside 10%..60% post-beat dead zone to 60% and passes outside zones immediately',()=>{
  const period=1000/60;
  const p=panel({LAB_TOUCH_PHASE_STEER:'1',LAB_REFRESH_HZ:60,LAB_INPUT_COALESCE_MS:8});
  p.setTime(100);
  p.input.noteBeat(100);
  p.pointer('down',10,20,100);

  // Move at +5ms (30% of 16.67ms) is inside [10%, 60%) -> steered to 100 + 0.6*period = 110ms.
  p.setTime(105);
  p.pointer('move',14,20,105.25);
  assert.equal(p.posted.length,1,'held in dead zone');
  assert.equal(p.timers.size,1);

  // Second move inside dead zone at +7ms coalesces into the same 110ms slot.
  p.advance(2);
  p.pointer('move',18,20,107.5);
  assert.equal(p.posted.length,1,'still held');
  p.advance(2.9); // now=109.9 < 110
  assert.equal(p.posted.length,1,'not emitted early');
  p.advance(0.2); // now=110.1 >= 110
  assert.equal(p.posted.length,2);
  assert.equal(p.posted[1].x,0.18);
  assert.equal(p.posted[1].at,107.5);
  assert.ok(Math.abs(p.posted[1]._atNow-(100+period*0.6))<1e-6,'flushed right at 60% beat phase');

  // Move at next beat +1ms (6% < 10%) after interval elapsed -> emits immediately without steering.
  const beat2=100+2*period; // 133.333ms (well past 110+8)
  p.setTime(beat2);
  p.input.noteBeat(beat2);
  p.setTime(beat2+1);
  p.pointer('move',25,20,beat2+1);
  assert.equal(p.posted.length,3,'<10% phase emits immediately');
  assert.equal(p.posted[2]._atNow,beat2+1);

  // Move at next beat +11ms (66% >= 60%) after interval elapsed -> emits immediately.
  const beat3=beat2+2*period;
  p.setTime(beat3);
  p.input.noteBeat(beat3);
  p.setTime(beat3+11);
  p.pointer('move',30,20,beat3+11);
  assert.equal(p.posted.length,4,'>=60% phase emits immediately');
  assert.equal(p.posted[3]._atNow,beat3+11);
});

test('LAB_TOUCH_PHASE_STEER=1 steers interval-coalesced target that lands in dead zone and respects LAB_REFRESH',()=>{
  // 120 Hz -> period = 8.333ms, dead zone = [0.833ms, 5.0ms)
  const period=1000/120;
  const p=panel({LAB_TOUCH_PHASE_STEER:true,LAB_REFRESH:120,LAB_INPUT_COALESCE_MS:4});
  p.setTime(100);
  p.input.noteBeat(100);
  p.pointer('down',0,0,100);
  p.setTime(100.5); // 6% (<10%), emits immediately (sent = 100.5)
  p.pointer('move',5,0,100.5);
  assert.equal(p.posted.length,2);

  // Next move at 100.6: next = sent + 4 = 104.5 -> place = 4.5ms in [0.833, 5.0) -> steered to 105.0ms!
  p.setTime(100.6);
  p.pointer('move',10,0,100.6);
  p.advance(4.3); // 104.9ms -> still waiting for 105.0ms
  assert.equal(p.posted.length,2);
  p.advance(0.2); // 105.1ms -> fires at 105.0ms
  assert.equal(p.posted.length,3);
  assert.ok(Math.abs(p.posted[2]._atNow-(100+period*0.6))<1e-6);

  // Works even when LAB_INPUT_COALESCE_MS=0.
  const z=panel({LAB_TOUCH_PHASE_STEER:'1',LAB_REFRESH_HZ:60,LAB_INPUT_COALESCE_MS:'0'});
  z.setTime(200);
  z.input.noteBeat(200);
  z.pointer('down',0,0,200);
  z.setTime(204); // 24% -> steered to 210ms
  z.pointer('move',5,0,204);
  assert.equal(z.posted.length,1);
  z.advance(6.1);
  assert.equal(z.posted.length,2);
  assert.ok(Math.abs(z.posted[1]._atNow-210)<1e-6);
});

test('LAB_TOUCH_PHASE_STEER=1 never delays reversal flushes, pointerdown/up/cancel, keys, or stale/missing beats',()=>{
  const period=1000/60;
  const p=panel({LAB_TOUCH_PHASE_STEER:'1',LAB_REFRESH_HZ:60,LAB_INPUT_COALESCE_MS:8});
  // Before any beat -> no steering.
  p.setTime(50);
  p.pointer('down',10,10,50);
  p.setTime(55);
  p.pointer('move',20,10,55);
  assert.equal(p.posted.length,2);

  // Fresh beat at 100; move in dead zone at 104 is held, then X reversal at 105 flushes BOTH immediately!
  p.setTime(100);
  p.input.noteBeat(100);
  p.setTime(104);
  p.pointer('move',30,10,104); // held for 110ms
  assert.equal(p.posted.length,2);
  p.setTime(105);
  p.pointer('move',28,10,105); // reversal inside dead zone!
  assert.equal(p.posted.length,4,'turning point and reversal both flushed immediately');
  assert.deepEqual(p.posted.slice(2).map(e=>[e.x,e._atNow]),[[0.3,105],[0.28,105]]);
  assert.equal(p.timers.size,0);

  // Up (phase 2) inside dead zone flushes any pending move and emits up immediately.
  p.setTime(106);
  p.pointer('move',26,10,106); // held
  assert.equal(p.posted.length,4);
  p.setTime(107);
  p.pointer('up',26,10,107);
  assert.equal(p.posted.length,6);
  assert.equal(p.posted[5].phase,2);
  assert.equal(p.posted[5]._atNow,107);

  // Stale beat (> 60 periods = >1000ms ago) -> no steering.
  p.setTime(100+period*61);
  p.pointer('down',10,10,p.performance.now());
  p.setTime(100+period*61+5); // would be 30% if beat weren't stale
  p.pointer('move',20,10,p.performance.now());
  assert.equal(p.posted.at(-1).phase,1,'stale beat does not steer');
  assert.equal(p.timers.size,0);

  // reset() clears lastBeatMs; future beat (now < lastBeatMs) does not steer.
  p.input.noteBeat(p.performance.now());
  p.input.reset();
  p.pointer('down',10,10,p.performance.now());
  p.setTime(p.performance.now()+5);
  p.pointer('move',20,10,p.performance.now());
  assert.equal(p.timers.size,0,'reset cleared lastBeatMs');

  p.input.noteBeat(p.performance.now()+50);
  p.pointer('down',10,10,p.performance.now());
  p.pointer('move',20,10,p.performance.now());
  assert.equal(p.timers.size,0,'future beat ignored');
});

test('ui.mjs wires orderedInput.noteBeat on frame arrival and forwards overdrawCull/seedMigrate',()=>{
  assert.match(uiSrc,/if\(type==='frame'\)\{\s*orderedInput\.noteBeat\(performance\.now\(\)\)/);
  assert.ok(uiSrc.includes('overdrawCull:window.LAB_METAL_OVERDRAW_CULL'));
  assert.ok(uiSrc.includes('seedMigrate:window.LAB_JIT_SEED_MIGRATE'));
});

// ============================================================================
// 2. Cross-Version OPFS JIT Descriptor Migration (LAB_JIT_SEED_MIGRATE)
// ============================================================================
const uleb=n=>{const out=[];do{const b=n&127;n>>>=7;out.push(n?b|128:b);}while(n);return out;};
const sleb=n=>{const out=[];for(;;){const b=n&127;n>>=7;if((n===0&&!(b&64))||(n===-1&&(b&64)))return [...out,b];out.push(b|128);}};
const section=(id,p)=>[id,...uleb(p.length),...p];
const vec=list=>[...uleb(list.length),...list.flat()];
const text=s=>[...uleb(s.length),...Buffer.from(s)];
const HEAD=[0,97,115,109,1,0,0,0];
const REGION_TYPE=[0x60,4,0x7e,0x7e,0x7e,0x7e,1,0x7e];
const TABLE_IMPORT=[...text('env'),...text('table'),1,0x70,0,0];
const IMPORTS=[[...text('env'),...text('memory'),2,3,0,0x80,0x80,4],TABLE_IMPORT];
const GUARD=[0x20,1,0x50,0x04,0x40,0x42,0,0x0f,0x0b];
const LOCALS=[2,1,0x7f,13,0x7e];
const codeSec=bodies=>section(10,vec(bodies.map(b=>[...uleb(b.length),...b])));
const wasmMod=bodies=>Uint8Array.from([...HEAD,...section(1,vec([REGION_TYPE])),...section(2,vec(IMPORTS)),
  ...section(3,vec(bodies.map(()=>[0]))),...section(7,vec([[...text('f'),0,0]])),...codeSec(bodies)]);

function regionWasm(n){
  // Simple valid kwemu-format Wasm region returning x + n (0 when cpu == 0).
  const body=[...LOCALS,...GUARD,0x20,0,0x42,...sleb(n),0x7c,0x0b];
  return wasmMod([body]);
}

/**
 * Build a synthetic KJR2 region descriptor (>= 64 bytes) whose payload carries
 * an embedded valid Wasm module after the 48-byte header:
 *   [0..3]  = 'KJR2' (0x32524a4b)
 *   [4..7]  = stamp (u32 LE)
 *   [8..11] = flags (bit 0 = force-reject by new emitter when checkReject=true)
 *   [12..15]= payloadLen (u32 LE)
 *   [48..48+payloadLen] = valid kwemu-format Wasm module bytes
 */
function makeDesc(n,stamp,{rejectOnNew=false}={}){
  const mod=regionWasm(n);
  const out=new Uint8Array(Math.max(64,48+mod.length));
  const dv=new DataView(out.buffer);
  dv.setUint32(0,0x32524a4b,true); // 'KJR2'
  dv.setUint32(4,stamp>>>0,true);
  dv.setUint32(8,rejectOnNew?1:0,true);
  dv.setUint32(12,mod.length,true);
  out.set(mod,48);
  return out;
}

/**
 * Build a real, tiny WebAssembly emitter module conforming to jit-emitter.mjs:
 * exports `memory` (4 pages), `input() -> 0`, `output() -> 65536`, `stamp() -> stampVal`,
 * `emit(len) -> outLen` (0 if magic!='KJR2' or (rejectFlag && flags&1) or len<48+payloadLen;
 * otherwise copies [48..48+payloadLen] to output() and returns payloadLen).
 */
function buildMockEmitterWasm(stampVal,{rejectFlagged=false}={}){
  const T_I32=[0x60,0,1,0x7f];
  const T_I32_I32=[0x60,1,0x7f,1,0x7f];
  const fInput=[0,0x41,0,0x0b];
  const fOutput=[0,0x41,...sleb(65536),0x0b];
  const fStamp=[0,0x41,...sleb(stampVal|0),0x0b];
  // emit(len=local 0) -> i32; locals: 1=plen, 2=i
  const rejectCheck=rejectFlagged?[
    0x41,8,0x28,2,0, 0x41,1,0x71, // load32(8) & 1
    0x04,0x40, 0x41,0,0x0f, 0x0b,
  ]:[];
  const fEmit=[
    1,2,0x7f, // 2 i32 locals (1=plen, 2=i)
    // if len < 48 return 0
    0x20,0, 0x41,48, 0x49, 0x04,0x40, 0x41,0,0x0f, 0x0b,
    // if load32(0) != 0x32524a4b return 0
    0x41,0, 0x28,2,0, 0x41,...sleb(0x32524a4b), 0x47, 0x04,0x40, 0x41,0,0x0f, 0x0b,
    ...rejectCheck,
    // plen = load32(12)
    0x41,12, 0x28,2,0, 0x21,1,
    // if plen == 0 || 48 + plen > len return 0
    0x20,1, 0x45, 0x04,0x40, 0x41,0,0x0f, 0x0b,
    0x20,1, 0x41,48, 0x6a, 0x20,0, 0x4b, 0x04,0x40, 0x41,0,0x0f, 0x0b,
    // loop copy bytes: for i = 0; i < plen; i++ -> mem[65536 + i] = mem[48 + i]
    0x41,0, 0x21,2,
    0x03,0x40,
      0x20,2, 0x20,1, 0x49,
      0x04,0x40,
        0x20,2, 0x41,...sleb(65536), 0x6a,
        0x20,2, 0x41,48, 0x6a, 0x2d,0,0,
        0x3a,0,0,
        0x20,2, 0x41,1, 0x6a, 0x21,2,
        0x0c,1,
      0x0b,
    0x0b,
    0x20,1, 0x0b,
  ];
  return Uint8Array.from([
    ...HEAD,
    ...section(1,vec([T_I32,T_I32_I32])),
    ...section(3,vec([[0],[0],[0],[1]])),
    ...section(5,vec([[0,4]])), // memory initial=4 pages
    ...section(7,vec([
      [...text('memory'),2,0],
      [...text('input'),0,0],
      [...text('output'),0,1],
      [...text('stamp'),0,2],
      [...text('emit'),0,3],
    ])),
    ...codeSec([fInput,fOutput,fStamp,fEmit]),
  ]);
}

const scratch=mkdtempSync(join(tmpdir(),'v31-host-'));
const threads=[],channels=[];
const {MessageChannel}=globalThis;
globalThis.MessageChannel=function(){const c=new MessageChannel();channels.push(c);return c;};
after(()=>{
  for(const t of threads)void t.terminate();
  for(const c of channels){c.port1.close();c.port2.close();}
  rmSync(scratch,{recursive:true,force:true});
});

let nextWorkerCfg=null;
const CLOSED=0;
globalThis.Worker=class{
  constructor(){
    this.stat=new Int32Array(new SharedArrayBuffer(4));
    const cfg=nextWorkerCfg;
    this.thread=new Thread(`const {parentPort,workerData}=require('node:worker_threads');
      const fs=require('node:fs'),{basename,join}=require('node:path');
      globalThis.self=globalThis;
      const {log}=console;
      console.log=line=>{if(!line.includes('Liftoff prewarm'))log(line);};
      const {stat,disk,emitterBytes,url}=workerData;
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
      globalThis.fetch=async u=>{
        const name=basename(u.pathname);
        if(name==='jit-emitter'&&emitterBytes)return {ok:true,arrayBuffer:async()=>emitterBytes.buffer.slice(emitterBytes.byteOffset,emitterBytes.byteOffset+emitterBytes.byteLength)};
        return {ok:false};
      };
      import(url).then(()=>parentPort.on('message',data=>{
        if(data==='ping')return parentPort.postMessage('pong');
        self.onmessage({data});
      }));`,{eval:true,workerData:{stat:this.stat,disk:cfg.disk,emitterBytes:cfg.emitterBytes,url:at('./jit-worker.mjs').href}});
    threads.push(this.thread);
    cfg.worker=this;
  }
  postMessage(data,transfer){this.thread.postMessage(data,transfer);}
  terminate(){return this.thread.terminate();}
};

let serial=0;
const keyMap=new Map();
const keyOf=bytes=>{
  const s=Buffer.from(bytes).toString('latin1');
  if(!keyMap.has(s))keyMap.set(s,(BigInt(keyMap.size+1)<<16n));
  return keyMap.get(s);
};

async function jitMachine({disk,emitterBytes=null,engineDigest='engine-v30',offvcpuEmit=true,seedMigrate=true,...opts}={}){
  const main=await import(`./modules.mjs?v31main${++serial}`);
  const cfg=nextWorkerCfg={disk,emitterBytes};
  main.beginModules(16<<20,true,true,false,{
    asyncJit:true,asyncMinBytes:8,jitWorkers:1,proactiveCluster:false,bootSuperWaitMs:2,postSuperWaitMs:0,
    live:{pack:'0',packN:16,stableMs:150,pretier:false,calls:12000,budgetMs:4,dedup:true},
    opfsJit:!!disk,engineDigest,offvcpuEmit,seedMigrate,...opts,
  });
  const {worker}=cfg;
  const ping=()=>new Promise(resolve=>{worker.thread.once('message',resolve);worker.postMessage('ping');});
  const m={
    main,
    stats:()=>main.moduleStats(16),
    closed:()=>Atomics.load(worker.stat,CLOSED),
    async ready(){await until('meta closed',()=>m.closed()>=1);},
    async settle(){main.notifyBootSettled();await ping();},
    async flush(){main.notifyOpfsFlush();await ping();},
    async close(){worker.postMessage({t:'close'});await ping();await worker.terminate();},
    client(id){
      let init=null,slots=0;
      main.initWorker({postMessage:p=>{init=p;}},{cpu:id});
      const port=init.jitAsyncPorts[0],waiting=new Map(),stored=[];
      port.onmessage=({data})=>{
        if(data.t==='prewarm-batch'){if(!data.cluster)stored.push(...data.items);return;}
        for(const item of data.items??[data])waiting.get(item.gen)?.({module:data.module,...item,t:data.t});
      };
      return {
        id,stored,
        ask(bytes,{slot,...extra}={}){
          const gen=++slots+7;
          port.postMessage({t:'compile',slot:slot??gen,gen,key:keyOf(bytes),bytes:bytes.slice(),...extra});
          return new Promise(resolve=>waiting.set(gen,resolve));
        },
      };
    },
  };
  return m;
}

const FOLDER='tabphone-v10-jit-cache';
const envMem={env:{memory:new WebAssembly.Memory({initial:1,maximum:65536,shared:true}),table:new WebAssembly.Table({initial:1,element:'anyfunc'})}};
const callRegion=({module,exportName},x)=>new WebAssembly.Instance(module,envMem).exports[exportName](x,1n,0n,0n);

function writeOpfsRecord(bytes,key,mask=1<<5){
  const rec=new Uint8Array(28+bytes.length);
  const dv=new DataView(rec.buffer);
  [0x54504a33,Number(key>>32n),Number(key&0xffffffffn),bytes.length,0,bytes.length,mask]
    .forEach((w,i)=>dv.setUint32(i*4,w,true));
  rec.set(bytes,28);
  return rec;
}

test('modules.mjs exposes opfsMigrated within liveHeader while keeping v29 trailing counter order',()=>{
  assert.ok(jitCounters.includes('opfsMigrated'));
  assert.ok(jitCounters.length*4<=liveHeader);
  const V29=['tfActivePromoted','tfActiveMs','tfActivePreempted','fgPrioServed','bgDeferred','opfsWritesDeferred','opfsFlushCount'];
  assert.deepEqual(jitCounters.slice(-V29.length),V29);
});

test('LAB_JIT_SEED_MIGRATE=1 migrates desc-v1 OPFS logs across host/metadata upgrades on the same engine ABI and truncates cleanly when engine/stamp changes',async()=>{
  const disk=mkdtempSync(join(scratch,'opfs-mig-'));
  const emV30=buildMockEmitterWasm(0x30303030);
  const emV31=buildMockEmitterWasm(0x31313131);
  assert.ok(WebAssembly.validate(emV30)&&WebAssembly.validate(emV31));

  // Session 1 (v30): save 3 UI descriptors and 2 boot descriptors.
  const m1=await jitMachine({disk,emitterBytes:emV30,engineDigest:'engine-v30',offvcpuEmit:true});
  await m1.ready();
  const cBoot=m1.client(12),cUi=m1.client(5);
  const bootDescs=[makeDesc(101,0x30303030),makeDesc(102,0x30303030)];
  const uiDescs=[makeDesc(201,0x30303030),makeDesc(202,0x30303030),makeDesc(203,0x30303030)];
  for(const d of bootDescs)assert.equal((await cBoot.ask(d,{hot:true})).t,'compiled');
  await m1.settle();
  for(const d of uiDescs)assert.equal((await cUi.ask(d)).t,'compiled');
  await m1.close();

  const meta1=JSON.parse(readFileSync(join(disk,FOLDER,'meta-s0.json'),'utf8'));
  assert.equal(meta1.kind,'desc-v1');
  assert.equal(meta1.engineDigest,'engine-v30');
  assert.equal(meta1.stamp,0x30303030);

  // Session 2 (same engine-v30 + stamp, legacy meta without kind or extra metadata fields):
  // migrates all 5 descriptors cleanly in-place!
  writeFileSync(join(disk,FOLDER,'meta-s0.json'),JSON.stringify({version:3,engineDigest:'engine-v30',stamp:0x30303030,shard:0}));
  const m2=await jitMachine({disk,emitterBytes:emV30,engineDigest:'engine-v30',offvcpuEmit:true,seedMigrate:true});
  const c2Ui=m2.client(5),c2Boot=m2.client(12);
  await until('migrated all 5',()=>m2.stats().opfsLoadedUnique===5);
  assert.equal(m2.stats().opfsMigrated,5);
  await until('delivered to CPUs',()=>c2Ui.stored.length===3&&c2Boot.stored.length===2);
  assert.deepEqual(c2Ui.stored.map(item=>callRegion(item,10n)).sort((a,b)=>Number(a-b)),[211n,212n,213n]);
  assert.deepEqual(c2Boot.stored.map(item=>callRegion(item,10n)).sort((a,b)=>Number(a-b)),[111n,112n]);
  const meta2=JSON.parse(readFileSync(join(disk,FOLDER,'meta-s0.json'),'utf8'));
  assert.equal(meta2.kind,'desc-v1');
  assert.equal(meta2.engineDigest,'engine-v30');
  assert.equal(meta2.stamp,0x30303030);
  await m2.close();

  // Session 3 (same v30 exact identity match): normal warm prewarm, opfsMigrated === 0.
  const m3=await jitMachine({disk,emitterBytes:emV30,engineDigest:'engine-v30',offvcpuEmit:true,seedMigrate:true});
  await until('warm reload 5',()=>m3.stats().opfsLoadedUnique===5);
  assert.equal(m3.stats().opfsMigrated,0);
  await m3.close();

  // Session 4 (upgrade to engine-v31 + new emitter stamp): different engine link has
  // different Header.calls[0..5] table indices -> MUST truncate stale v30 logs cleanly!
  const m4=await jitMachine({disk,emitterBytes:emV31,engineDigest:'engine-v31',offvcpuEmit:true,seedMigrate:true});
  await m4.ready();
  await sleep(40);
  assert.equal(m4.stats().opfsLoadedUnique,0);
  assert.equal(m4.stats().opfsMigrated,0);
  assert.equal(readFileSync(join(disk,FOLDER,'ui-cache-s0.bin')).length,0,'stale v30 ui log truncated');
  assert.equal(readFileSync(join(disk,FOLDER,'cache-s0.bin')).length,0,'stale v30 boot log truncated');
  const meta4=JSON.parse(readFileSync(join(disk,FOLDER,'meta-s0.json'),'utf8'));
  assert.equal(meta4.engineDigest,'engine-v31');
  assert.equal(meta4.stamp,0x31313131);
  assert.equal(meta4.kind,'desc-v1');
  await m4.close();
});

test('LAB_JIT_SEED_MIGRATE=1 migrates legacy pre-v31 meta without kind on matching engine ABI, and filters \\0asm + rejected descriptors',async()=>{
  const emV31=buildMockEmitterWasm(0x31313131,{rejectFlagged:true});

  // Case A: legacy meta (no `kind`) with KJR2 descriptors and matching engine ABI -> migrates cleanly.
  const diskLegacyDesc=mkdtempSync(join(scratch,'opfs-leg-desc-'));
  mkdirSync(join(diskLegacyDesc,FOLDER),{recursive:true});
  const d1=makeDesc(301,0x31313131),d2=makeDesc(302,0x31313131);
  writeFileSync(join(diskLegacyDesc,FOLDER,'ui-cache-s0.bin'),Buffer.concat([writeOpfsRecord(d1,keyOf(d1)),writeOpfsRecord(d2,keyOf(d2))]));
  writeFileSync(join(diskLegacyDesc,FOLDER,'cache-s0.bin'),new Uint8Array(0));
  writeFileSync(join(diskLegacyDesc,FOLDER,'meta-s0.json'),JSON.stringify({version:3,engineDigest:'engine-v31',stamp:0x31313131,shard:0}));
  const mA=await jitMachine({disk:diskLegacyDesc,emitterBytes:emV31,engineDigest:'engine-v31',offvcpuEmit:true,seedMigrate:true});
  await until('legacy desc migrate',()=>mA.stats().opfsLoadedUnique===2);
  assert.equal(mA.stats().opfsMigrated,2);
  assert.equal(JSON.parse(readFileSync(join(diskLegacyDesc,FOLDER,'meta-s0.json'),'utf8')).kind,'desc-v1');
  await mA.close();

  // Case B: legacy meta (no `kind`) with raw Wasm (\0asm) records -> truncates to 0!
  const diskLegacyWasm=mkdtempSync(join(scratch,'opfs-leg-wasm-'));
  mkdirSync(join(diskLegacyWasm,FOLDER),{recursive:true});
  const w1=regionWasm(401);
  writeFileSync(join(diskLegacyWasm,FOLDER,'ui-cache-s0.bin'),writeOpfsRecord(w1,keyOf(w1)));
  writeFileSync(join(diskLegacyWasm,FOLDER,'cache-s0.bin'),new Uint8Array(0));
  writeFileSync(join(diskLegacyWasm,FOLDER,'meta-s0.json'),JSON.stringify({version:3,engineDigest:'engine-v31',stamp:0x31313131,shard:0}));
  const mB=await jitMachine({disk:diskLegacyWasm,emitterBytes:emV31,engineDigest:'engine-v31',offvcpuEmit:true,seedMigrate:true});
  await mB.ready();
  await sleep(40);
  assert.equal(mB.stats().opfsLoadedUnique,0);
  assert.equal(mB.stats().opfsMigrated,0);
  assert.equal(readFileSync(join(diskLegacyWasm,FOLDER,'ui-cache-s0.bin')).length,0);
  await mB.close();

  // Case C: legacy meta with 2 good descriptors + 1 smuggled \0asm record + 1 rejected descriptor -> compiles the 2 good ones cleanly!
  const diskMixed=mkdtempSync(join(scratch,'opfs-mixed-'));
  mkdirSync(join(diskMixed,FOLDER),{recursive:true});
  const g1=makeDesc(501,0x31313131),g2=makeDesc(502,0x31313131);
  const badDesc=makeDesc(503,0x31313131,{rejectOnNew:true});
  const smuggledWasm=regionWasm(504);
  writeFileSync(join(diskMixed,FOLDER,'ui-cache-s0.bin'),Buffer.concat([
    writeOpfsRecord(g1,keyOf(g1)),
    writeOpfsRecord(smuggledWasm,keyOf(smuggledWasm)),
    writeOpfsRecord(badDesc,keyOf(badDesc)),
    writeOpfsRecord(g2,keyOf(g2)),
  ]));
  writeFileSync(join(diskMixed,FOLDER,'cache-s0.bin'),new Uint8Array(0));
  writeFileSync(join(diskMixed,FOLDER,'meta-s0.json'),JSON.stringify({version:3,engineDigest:'engine-v31',stamp:0x31313131,shard:0,kind:'desc-v1',extra:'old-host'}));
  const mC=await jitMachine({disk:diskMixed,emitterBytes:emV31,engineDigest:'engine-v31',offvcpuEmit:true,seedMigrate:true});
  const cC=mC.client(5);
  await until('mixed migrate 2 valid',()=>mC.stats().opfsLoadedUnique===2);
  await until('delivered 2 valid',()=>cC.stored.length===2);
  assert.equal(mC.stats().opfsMigrated,2);
  assert.deepEqual(cC.stored.map(item=>callRegion(item,1n)).sort((a,b)=>Number(a-b)),[502n,503n]);
  await mC.close();

  // Case D: all migrated descriptors rejected by emitter probe -> truncates cleanly to 0!
  const diskAllBad=mkdtempSync(join(scratch,'opfs-allbad-'));
  mkdirSync(join(diskAllBad,FOLDER),{recursive:true});
  const b1=makeDesc(505,0x31313131,{rejectOnNew:true});
  writeFileSync(join(diskAllBad,FOLDER,'ui-cache-s0.bin'),writeOpfsRecord(b1,keyOf(b1)));
  writeFileSync(join(diskAllBad,FOLDER,'cache-s0.bin'),new Uint8Array(0));
  writeFileSync(join(diskAllBad,FOLDER,'meta-s0.json'),JSON.stringify({version:3,engineDigest:'engine-v31',stamp:0x31313131,shard:0}));
  const mD=await jitMachine({disk:diskAllBad,emitterBytes:emV31,engineDigest:'engine-v31',offvcpuEmit:true,seedMigrate:true});
  await mD.ready();
  await sleep(40);
  assert.equal(mD.stats().opfsLoadedUnique,0);
  assert.equal(mD.stats().opfsMigrated,0);
  assert.equal(readFileSync(join(diskAllBad,FOLDER,'ui-cache-s0.bin')).length,0,'un-emittable log truncated');
  await mD.close();
});

test('OPFS truncates to 0 whenever seedMigrate=false, offvcpuEmit=false, old kind=wasm, or version/shard/engine/stamp mismatch',async()=>{
  const emV31=buildMockEmitterWasm(0x31313131);
  const d1=makeDesc(601,0x31313131);
  const cases=[
    ['seedMigrate=false',{version:3,engineDigest:'engine-v31',stamp:0x31313131,shard:0,kind:'desc-v1',extra:'old'},{offvcpuEmit:true,seedMigrate:false}],
    ['offvcpuEmit=false',{version:3,engineDigest:'engine-v31',stamp:0x31313131,shard:0,kind:'desc-v1',extra:'old'},{offvcpuEmit:false,seedMigrate:true}],
    ['old kind=wasm',{version:3,engineDigest:'engine-v31',stamp:0x31313131,shard:0,kind:'wasm'},{offvcpuEmit:true,seedMigrate:true}],
    ['version mismatch',{version:2,engineDigest:'engine-v31',stamp:0x31313131,shard:0,kind:'desc-v1'},{offvcpuEmit:true,seedMigrate:true}],
    ['shard mismatch',{version:3,engineDigest:'engine-v31',stamp:0x31313131,shard:1,kind:'desc-v1'},{offvcpuEmit:true,seedMigrate:true}],
    ['engineDigest mismatch',{version:3,engineDigest:'engine-v30',stamp:0x31313131,shard:0,kind:'desc-v1'},{offvcpuEmit:true,seedMigrate:true}],
    ['stamp mismatch',{version:3,engineDigest:'engine-v31',stamp:0x30303030,shard:0,kind:'desc-v1'},{offvcpuEmit:true,seedMigrate:true}],
  ];
  for(const [label,oldMeta,opts] of cases){
    const disk=mkdtempSync(join(scratch,'opfs-trunc-'));
    mkdirSync(join(disk,FOLDER),{recursive:true});
    writeFileSync(join(disk,FOLDER,'ui-cache-s0.bin'),writeOpfsRecord(d1,keyOf(d1)));
    writeFileSync(join(disk,FOLDER,'cache-s0.bin'),writeOpfsRecord(d1,keyOf(d1),1<<12));
    writeFileSync(join(disk,FOLDER,'meta-s0.json'),JSON.stringify(oldMeta));
    const m=await jitMachine({disk,emitterBytes:emV31,engineDigest:'engine-v31',...opts});
    await m.ready();
    await sleep(30);
    assert.equal(m.stats().opfsLoadedUnique,0,label);
    assert.equal(m.stats().opfsMigrated,0,label);
    assert.equal(readFileSync(join(disk,FOLDER,'ui-cache-s0.bin')).length,0,label+' ui truncated');
    assert.equal(readFileSync(join(disk,FOLDER,'cache-s0.bin')).length,0,label+' boot truncated');
    const updated=JSON.parse(readFileSync(join(disk,FOLDER,'meta-s0.json'),'utf8'));
    assert.equal(updated.kind,opts.offvcpuEmit?'desc-v1':'wasm',label+' kind');
    await m.close();
  }
});

// ============================================================================
// 3. WebGPU Opaque Full-Screen Overdraw Culling (LAB_METAL_OVERDRAW_CULL)
// ============================================================================
globalThis.GPUBufferUsage??={MAP_READ:1,COPY_SRC:4,COPY_DST:8,INDEX:16,VERTEX:32,UNIFORM:64,STORAGE:128,INDIRECT:256};
globalThis.GPUTextureUsage??={COPY_SRC:1,COPY_DST:2,TEXTURE_BINDING:4,STORAGE_BINDING:8,RENDER_ATTACHMENT:16};
globalThis.GPUMapMode??={READ:1};

const mBase=2**40;
const mSet=(v,p,...xs)=>xs.forEach((x,i)=>v.setUint32(p+4*i,x,true));
const mWord=(v,p,...xs)=>xs.forEach((x,i)=>v.setBigUint64(p+8*i,BigInt(x),true));
function mBuild(n,fill){const b=new Uint8Array(n);fill(new DataView(b.buffer),b);return b;}
const mJoin=(...parts)=>new Uint8Array(Buffer.concat(parts));
const mOp=(tag,...args)=>mBuild(8+8*args.length,v=>{mSet(v,0,tag,8+8*args.length);mWord(v,8,...args);});
const mMsg=(type,size,id,fill=()=>{})=>mBuild(size,(v,b)=>{mSet(v,0,type,size);mWord(v,16,id);fill(v,b);});
const mBuf=(id,at,size)=>mMsg(517,48,id,v=>mWord(v,32,at,size));
const mTex=(id,w=16,h=16,fmt=80)=>mMsg(519,104,id,v=>{mSet(v,56,fmt,2,w,h,1,1,1,1);});
const mPass=(...colors)=>mBuild(160+88*colors.length,b=>{
  mSet(b,0,1,b.byteLength);
  const v=new DataView(b.buffer,8);
  mSet(v,0,colors.length);
  colors.forEach(({id,load=2,store=1,clear=0},i)=>{
    const p=152+88*i;
    mWord(v,p,id);
    for(let c=0;c<4;c++)v.setFloat64(p+16+8*c,clear,true);
    mSet(v,p+48,load,store);
  });
});

function fixedPipeMsg(id,lib,{vs='fixed_vert_lph_spc',fs='fixed_frag_lph_cph',fmt=80,mask=15,blend=0,samples=1,flags=4,depth=0,slots=1,slot1Mask=0}={}){
  return mMsg(525,640,id,(v,b)=>{
    mWord(v,24,lib,lib);
    b.set(new TextEncoder().encode(vs),496);
    b.set(new TextEncoder().encode(fs),528);
    mSet(v,40,496,vs.length,528,fs.length);
    mSet(v,80,560,1,576,4);
    mSet(v,96,samples,slots,depth,0,flags);
    mSet(v,128,fmt);
    if(blend){
      mSet(v,132,1);
      mSet(v,136,1,5,0); // src=one, dst=one-minus-src-alpha, op=add
      mSet(v,148,1,5,0);
    }
    mSet(v,160,mask);
    if(slots>1){
      mSet(v,168,fmt);
      mSet(v,200,slot1Mask);
    }
    mSet(v,560,1,32,1,1);
    [[0,31,0,1],[1,27,16,1],[2,27,24,1],[3,9,28,1]].forEach((a,i)=>mSet(v,576+16*i,...a));
  });
}

function mockMetalCompiler({fragCode='fn airColor(a:vec4f,b:vec4f,c:vec4f,d:vec4f)->vec4f{return a;}',fragBindings=0}={}){
  const memory=new WebAssembly.Memory({initial:1});
  let profile=0;
  return {
    memory,reserve:()=>1024,result:()=>0,textured_stage:()=>0,
    fixed_bindings:()=>profile===10?fragBindings:0,
    compile_with_constants(p){
      profile=p;
      const src=p===9?'fn airVertex(p:vec4f,u:vec2f,s:vec2f,c:vec4f)->AirVertex{return AirVertex(p,c,u,s);}':fragCode;
      const bytes=new TextEncoder().encode(src);
      new Uint8Array(memory.buffer).set(bytes);
      return bytes.length;
    },
  };
}

function mockMetalGpu({recordPasses=null}={}){
  const makePipe=()=>({getBindGroupLayout:()=>({})});
  return {
    features:new Set(),
    limits:{maxStorageBufferBindingSize:128<<20,maxTextureDimension3D:2048,maxTextureArrayLayers:256},
    createBuffer({size}){
      const data=new Uint8Array(size);
      return {size,data,mapAsync:async()=>{},getMappedRange:()=>data.buffer,unmap(){},destroy(){}};
    },
    createTexture({size,format,mipLevelCount=1}){
      const data=new Uint8Array(size[0]*size[1]*4);
      const t={size,format,data,createView:()=>({texture:t}),destroy(){}};
      return t;
    },
    createBindGroup({entries}){return {entries};},
    createSampler:d=>({...d}),
    createBindGroupLayout:()=>({}),
    createPipelineLayout:()=>({}),
    createShaderModule:({code})=>({code,getCompilationInfo:async()=>({messages:[]})}),
    createRenderPipeline:makePipe,
    createRenderPipelineAsync:async()=>makePipe(),
    pushErrorScope(){},
    popErrorScope:async()=>null,
    createCommandEncoder(){
      const todo=[];
      return {
        copyBufferToBuffer(a,ao,b,bo,n){todo.push(()=>b.data.set(a.data.subarray(ao,ao+n),bo));},
        copyTextureToBuffer(src,dst,[w,h]){
          todo.push(()=>{
            for(let y=0;y<h;y++){
              const sOff=y*src.texture.size[0]*4,dOff=(dst.offset||0)+y*(dst.bytesPerRow||w*4);
              dst.buffer.data.set(src.texture.data.subarray(sOff,sOff+w*4),dOff);
            }
          });
        },
        copyBufferToTexture(){},copyTextureToTexture(){},clearBuffer(){},
        beginRenderPass({colorAttachments:[c]}){
          const rec={loadOp:c.loadOp,draws:0};
          recordPasses?.push(rec);
          let bind=null,dynOff=0;
          todo.push(()=>{if(c.loadOp==='clear')c.view.texture.data.fill(Math.round(c.clearValue[0]*255));});
          return {
            setPipeline(){},setVertexBuffer(){},setViewport(){},setScissorRect(){},setBlendConstant(){},
            setBindGroup(_,g,offs){bind=g;dynOff=offs?.[0]??0;},
            draw(count){
              rec.draws++;
              const g=bind,o=dynOff;
              // For opaque mock draws, use uniform byte 368+60 (m15) or vertex-slab color byte at 368 as fill value.
              todo.push(()=>{
                const uBuf=g.entries.find(e=>e.binding===0)?.resource?.buffer;
                // Read a deterministic per-draw tag from uniform offset + 368 + 44 (m11, unused in 2D ortho!)
                const tag=uBuf?uBuf.data[o+368+44]:1;
                if(count===4)c.view.texture.data.fill(tag); // full-screen quad overwrites entire target
                else for(let i=0;i<16;i++)c.view.texture.data[i]=(c.view.texture.data[i]+tag)&255; // partial draw
              });
            },
            end(){},
          };
        },
        finish:()=>todo,
      };
    },
    queue:{
      writeBuffer(b,at,data){b.data.set(data,at);},
      submit(list){for(const todo of list)for(const fn of todo)fn();},
      onSubmittedWorkDone:async()=>{},
    },
  };
}

test('metal-pipeline.mjs tags opaqueCover strictly and conservatively',async()=>{
  const make=async(pipeOpts,compOpts)=>{
    const gpu=mockMetalGpu();
    const cmd=new MetalCommands(gpu,{id:1,device:{}},()=>{},mockMetalCompiler(compOpts));
    cmd.objects.set(mBase+1,{kind:'library',size:4,next:4,bytes:new Uint8Array(4)});
    await cmd.control(fixedPipeMsg(mBase+2,mBase+1,pipeOpts),1);
    return cmd.objects.get(mBase+2);
  };
  const opaque=await make({});
  assert.equal(opaque.opaqueCover,true);
  assert.equal(opaque.writesMemory,false);
  assert.equal(opaque.linearPos,true);

  assert.equal((await make({blend:1})).opaqueCover,false,'blended pipeline is not opaqueCover');
  assert.equal((await make({mask:7})).opaqueCover,false,'partial color writeMask is not opaqueCover');
  assert.equal((await make({samples:4})).opaqueCover,false,'MSAA pipeline is not opaqueCover');
  assert.equal((await make({samples:4,flags:5})).opaqueCover,false,'alphaToCoverage is not opaqueCover');
  assert.equal((await make({depth:252})).opaqueCover,false,'depth-stencil pipeline is not opaqueCover');
  assert.equal((await make({slots:2,mask:0,slot1Mask:15},{fragBindings:1<<7})).opaqueCover,false,'slot 1 is not opaqueCover');
  assert.equal((await make({},{fragBindings:8})).opaqueCover,false,'fetchColor is not opaqueCover');
  assert.equal((await make({},{fragBindings:1<<24})).opaqueCover,false,'readMask is not opaqueCover');
  assert.equal((await make({},{fragCode:'fn airColor(a:vec4f,b:vec4f,c:vec4f,d:vec4f)->vec4f{discard;return a;}'})).opaqueCover,false,'discard shader is not opaqueCover');
  const rw=await make({},{fragCode:'var<storage,read_write> outBuf:array<u32>; fn airColor(a:vec4f,b:vec4f,c:vec4f,d:vec4f)->vec4f{return a;}'});
  assert.equal(rw.writesMemory,true);
  assert.equal(rw.opaqueCover,false,'storage-write shader is not opaqueCover');
  const pathPipe=await make({vs:'path_blit_vert_lph',fs:'attachment_clear_frag_lph'});
  assert.equal(pathPipe.opaqueCover,false,'path pipeline is not opaqueCover');
});

test('quadCoversTarget proves exact full-NDC coverage and rejects every partial, clipped, or degenerate draw',()=>{
  // Full-screen single triangle
  assert.equal(quadCoversTarget([[-1,-1,0.5,1],[3,-1,0.5,1],[-1,3,0.5,1]],3),true);
  assert.equal(quadCoversTarget([[-1,-1,0.5,1],[-1,3,0.5,1],[3,-1,0.5,1]],4),true);
  // Full-screen triangle-strip quad (both orientations)
  assert.equal(quadCoversTarget([[-1,-1,0,1],[1,-1,0,1],[-1,1,0,1],[1,1,0,1]],4),true);
  assert.equal(quadCoversTarget([[-1,1,1,1],[1,1,1,1],[-1,-1,1,1],[1,-1,1,1]],4),true);
  // Full-screen triangle-list quad (6 verts)
  assert.equal(quadCoversTarget([[-1,-1,0.2,1],[1,-1,0.2,1],[1,1,0.2,1],[-1,-1,0.2,1],[1,1,0.2,1],[-1,1,0.2,1]],3),true);
  // Oversized / ortho float32 rounded quad
  const w=1170,h=2532;
  const ortho=(x,y)=>[Math.fround(x*(2/w)-1),Math.fround(1-y*(2/h)),0.5,1];
  assert.equal(quadCoversTarget([ortho(0,0),ortho(w,0),ortho(0,h),ortho(w,h)],4),true);

  // Reject partial quads (icon, half screen, 1px margin!)
  assert.equal(quadCoversTarget([ortho(10,10),ortho(110,10),ortho(10,110),ortho(110,110)],4),false,'icon quad');
  assert.equal(quadCoversTarget([[-1,-1,0,1],[0,-1,0,1],[-1,1,0,1],[0,1,0,1]],4),false,'half-screen quad');
  assert.equal(quadCoversTarget([ortho(1,0),ortho(w,0),ortho(1,h),ortho(w,h)],4),false,'1px inset must not be marked cover');
  // Reject clipped Z / W / NaN
  assert.equal(quadCoversTarget([[-1,-1,-0.01,1],[1,-1,0,1],[-1,1,0,1],[1,1,0,1]],4),false,'z < 0 clipped');
  assert.equal(quadCoversTarget([[-1,-1,1.01,1],[1,-1,0,1],[-1,1,0,1],[1,1,0,1]],4),false,'z > w clipped');
  assert.equal(quadCoversTarget([[-1,-1,0,0],[1,-1,0,1],[-1,1,0,1],[1,1,0,1]],4),false,'w <= 0');
  assert.equal(quadCoversTarget([[NaN,-1,0,1],[1,-1,0,1],[-1,1,0,1],[1,1,0,1]],4),false,'NaN');
  // Reject bowtie / duplicate / non-convex / bad primitive / bad count
  assert.equal(quadCoversTarget([[-1,-1,0,1],[1,-1,0,1],[1,1,0,1],[-1,1,0,1]],4),false,'bowtie strip');
  assert.equal(quadCoversTarget([[-1,-1,0,1],[1,-1,0,1],[-1,1,0,1],[-1,-1,0,1],[1,-1,0,1],[-1,1,0,1]],3),false,'duplicate triangle');
  assert.equal(quadCoversTarget([[-1,-1,0,1],[1,-1,0,1],[-1,1,0,1],[1,1,0,1]],2),false,'line-strip');
  assert.equal(quadCoversTarget([[-1,-1,0,1],[1,-1,0,1]],3),false,'only 2 verts');
});

test('cullOverdraw drops pure draws behind a proven full-screen opaque cover and stops at barriers/snapshots/queries/side-effects',()=>{
  const opaquePipe={opaqueCover:true,writesMemory:false,slot:0};
  const blendPipe={opaqueCover:false,writesMemory:false,slot:0};
  const fullClip=[[-1,-1,0.5,1],[1,-1,0.5,1],[-1,1,0.5,1],[1,1,0.5,1]];
  const cover=(name,extra={})=>({name,pipe:opaquePipe,instances:1,primitive:4,cullMode:'none',clipVerts:fullClip,...extra});
  const pure=(name,extra={})=>({name,pipe:blendPipe,instances:1,primitive:4,...extra});

  // 2 draws before full-screen cover are dropped; 1 draw after is kept.
  const r1=cullOverdraw([pure('bg0'),pure('bg1'),cover('wall'),pure('icon')],1170,2532);
  assert.deepEqual(r1.draws.map(d=>d.name),['wall','icon']);
  assert.equal(r1.culled,2);
  assert.equal(r1.coversAll,true);

  // Two full-screen covers -> first cover and everything behind it are dropped.
  const r2=cullOverdraw([pure('a'),cover('c1'),pure('b'),cover('c2')],1170,2532);
  assert.deepEqual(r2.draws.map(d=>d.name),['c2']);
  assert.equal(r2.culled,3);
  assert.equal(r2.coversAll,true);

  // Partial scissor, partial viewport, cullMode!=none, instances>1, index, indirect, or unverified vertices never cull!
  for(const [label,bad] of [
    ['partial scissor',cover('c',{scissor:[0,0,500,2532]})],
    ['partial viewport',cover('c',{viewport:[0,0,500,2532,0,1]})],
    ['cullMode back',cover('c',{cullMode:'back'})],
    ['instances 2',cover('c',{instances:2})],
    ['indexed',cover('c',{index:{}})],
    ['indirect',cover('c',{indirect:{}})],
    ['no geometry proof',cover('c',{clipVerts:null})],
  ]){
    const r=cullOverdraw([pure('a'),bad],1170,2532);
    assert.equal(r.culled,0,label);
    assert.equal(r.draws.length,2,label);
    assert.equal(r.coversAll,false,label);
  }

  // Barrier, snapshot, occlusion query, auxiliary slot, writesMemory, and generic stop culling and protect prior draws.
  for(const [label,blocker] of [
    ['barrier',pure('blk',{barrier:true})],
    ['snapshot',pure('blk',{snapshot:{}})],
    ['occlusion query',pure('blk',{offset:0})],
    ['aux slot',pure('blk',{pipe:{...blendPipe,slot:1}})],
    ['writesMemory',pure('blk',{pipe:{...blendPipe,writesMemory:true}})],
    ['generic',pure('blk',{pipe:{...blendPipe,generic:true}})],
  ]){
    const r=cullOverdraw([pure('before'),blocker,pure('between'),cover('wall')],1170,2532);
    assert.deepEqual(r.draws.map(d=>d.name),['before','blk','wall'],label);
    assert.equal(r.culled,1,label+' culls only between blocker and wall');
    assert.equal(r.coversAll,false,label);
  }
});

test('MetalCommands + Render end-to-end overdraw culling matches unculled pixels bit-for-bit and honors overdrawCull flag',async()=>{
  const runScene=async(overdrawCull,{dirtyVertexBefore=false,directActive=true}={})=>{
    const passes=[];
    const gpu=mockMetalGpu({recordPasses:passes});
    const mem=new WebAssembly.Memory({initial:4,maximum:4,shared:true});
    const ram=new Uint8Array(mem.buffer),evict=new Int32Array(new SharedArrayBuffer(4));
    const profile={};
    const device={overdrawCull,profile};
    const link=new MetalLink(device,()=>{});
    if(directActive){
      link.enableDirectRam(true);
      link.attachDirectRam(mem.buffer,evict,mem);
      link.directVerified=true;
      for(let p=0;p<32;p++)link._pfnTable(1)[p]=p+1;
    }
    const read=(at,n)=>{
      const out=new Uint8Array(n);
      for(let i=0;i<n;i++){
        const pos=at+i,pfn=(pos>>>12)+1;
        out[i]=ram[pfn*4096+(pos&4095)];
      }
      return out;
    };
    const write=(at,b)=>{
      for(let i=0;i<b.length;i++){
        const pos=at+i,pfn=(pos>>>12)+1;
        ram[pfn*4096+(pos&4095)]=b[i];
      }
    };
    const memory={id:1,link:directActive?link:null,device,validate(){},read:async(a,n)=>read(a,n),write:async(a,b)=>write(a,b)};
    const cmd=new MetalCommands(gpu,memory,()=>{},mockMetalCompiler());
    cmd.objects.set(mBase+1,{kind:'library',size:4,next:4,bytes:new Uint8Array(4)});
    await cmd.control(fixedPipeMsg(mBase+10,mBase+1,{}),1); // opaqueCover=true
    await cmd.control(fixedPipeMsg(mBase+11,mBase+1,{blend:1}),2); // opaqueCover=false
    await cmd.control(mBuf(mBase+20,4096,16384),3); // vertex + uniform buffer
    await cmd.control(mBuf(mBase+21,32768,4096),4); // readback output
    await cmd.control(mTex(mBase+30,16,16,80),5);

    // Populate vertex & uniform buffer:
    //   off 0..127:    full-screen triangle-strip quad (4 verts * 32B) in [0..16, 0..16]
    //   off 256..383:  partial icon quad (4 verts * 32B) in [2..6, 2..6]
    //   off 512..575:  ortho mat4x4 for 16x16 with tag byte 0x22 at m11 (offset 44)
    //   off 768..831:  ortho mat4x4 for 16x16 with tag byte 0x77 at m11
    //   off 1024..1087: ortho mat4x4 for 16x16 with tag byte 0x11 at m11
    const bufData=new Uint8Array(2048);
    const dv=new DataView(bufData.buffer);
    const writeVert=(baseOff,i,x,y)=>{
      const p=baseOff+i*32;
      dv.setFloat32(p,x,true);dv.setFloat32(p+4,y,true);dv.setFloat32(p+8,0.5,true);dv.setFloat32(p+12,1,true);
    };
    [[0,0],[16,0],[0,16],[16,16]].forEach(([x,y],i)=>writeVert(0,i,x,y));
    [[2,2],[6,2],[2,6],[6,6]].forEach(([x,y],i)=>writeVert(256,i,x,y));
    const writeOrtho=(off,tag)=>{
      const m=[2/16,0,0,0, 0,-2/16,0,0, 0,0,1,0, -1,1,0,1];
      m.forEach((v,i)=>dv.setFloat32(off+i*4,v,true));
      bufData[off+44]=tag; // m11 low byte used by mock GPU to identify draw color
    };
    writeOrtho(512,0x22);
    writeOrtho(768,0x77);
    writeOrtho(1024,0x11);
    write(4096,bufData);

    const ops=[];
    if(dirtyVertexBefore){
      // Blit-fill 4 bytes inside vertex buffer before render pass -> readSync must return null!
      ops.push(mOp(3),mOp(12298,mBase+20,16,4,0),mOp(4));
    }
    ops.push(
      mPass({id:mBase+30,load:1,store:1}),
      // Draw 0: earlier opaque draw (should be culled by Draw 2)
      mOp(4096,mBase+10),mOp(4097,mBase+20,0,1),mOp(4097,mBase+20,512,2),mOp(4102,4,0,4),
      // Draw 1: earlier blended partial draw (should be culled by Draw 2)
      mOp(4096,mBase+11),mOp(4097,mBase+20,256,1),mOp(4097,mBase+20,512,2),mOp(4102,3,0,3),
      // Draw 2: PROVEN full-screen opaque quad (covers all 16x16 with tag 0x77!)
      mOp(4096,mBase+10),mOp(4097,mBase+20,0,1),mOp(4097,mBase+20,768,2),mOp(4102,4,0,4),
      // Draw 3: partial opaque icon quad AFTER Draw 2 (MUST NOT be culled and MUST NOT cull Draw 2!)
      mOp(4096,mBase+10),mOp(4097,mBase+20,256,1),mOp(4097,mBase+20,1024,2),mOp(4102,3,0,3),
      mOp(4),
      mOp(3),mOp(12291,mBase+30,mBase+21,0,0,0,0,0,16,16,1,0,256,0),mOp(4),
    );
    await cmd.execute(mJoin(...ops));
    return {pixels:read(32768,4096),culled:cmd.stats.overdrawCulled,profileCulled:profile.overdrawCulled||0,passes};
  };

  const off=await runScene(false);
  const on=await runScene(true);
  assert.deepEqual(on.pixels,off.pixels,'culled render produces bit-identical pixels');
  assert.equal(off.culled,0);
  assert.equal(off.passes[0].draws,4);
  assert.equal(off.passes[0].loadOp,'load');
  assert.equal(on.culled,2,'dropped Draw 0 and Draw 1 behind Draw 2');
  assert.equal(on.profileCulled,2);
  assert.equal(on.passes[0].draws,2,'only Draw 2 and Draw 3 executed');
  assert.equal(on.passes[0].loadOp,'clear','full-screen cover converted loadOp=load to clear');

  // Dirty vertex buffer or inactive Direct RAM -> conservative 0 culls!
  const dirty=await runScene(true,{dirtyVertexBefore:true});
  assert.equal(dirty.culled,0,'dirty buffer prevents synchronous geometry read');
  const noDirect=await runScene(true,{directActive:false});
  assert.equal(noDirect.culled,0,'without Direct RAM, never guesses geometry');
});

// ============================================================================
// 4. Tabphone v31 Host & Relay Wiring (server.mjs, worker.mjs, relay/build.mjs)
// ============================================================================
const serverSrc=readFileSync(at('./server.mjs'),'utf8');
const workerSrc=readFileSync(at('./worker.mjs'),'utf8');
const buildSrc=readFileSync(at('./relay/build.mjs'),'utf8');

function defined(name,vars={}){
  const lines=serverSrc.split('\n').filter(line=>line.trim().startsWith(name+':'));
  assert.equal(lines.length,1,name);
  const expr=lines[0].trim().slice(name.length+1).replace(/,$/,'');
  const ikernelV31=vars.LAB_IKERNEL_V31==='1';
  const lean=Number(vars.LAB_LEAN||0);
  const jetsam=vars.LAB_JETSAM==='1';
  return new Function('process','ikernelV31','lean','jetsam',`return ${expr}`)({env:vars},ikernelV31,lean,jetsam);
}

test('server.mjs wires v31 engines, ikernel-0.3.1-v31, and all v31 LAB_* defines',()=>{
  const load=vars=>JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',
    `const {paths}=await import(${JSON.stringify(at('./server.mjs').href)});console.log(JSON.stringify(paths));process.exit();`],
  {env:{PATH:process.env.PATH,LAB_GUEST_VERSION:'0.3.1',...vars},stdio:['ignore','pipe','pipe']}));

  for(const LAB_ENGINE of ['v31','v31dev','v31stats'])
    assert.equal(load({LAB_ENGINE,LAB_TELEMETRY:'1'})['unkernel-system'],`engine-${LAB_ENGINE}.wasm`);
  assert.throws(()=>load({LAB_ENGINE:'v31stats'}),/instrumented CPU engines require LAB_TELEMETRY=1/);
  assert.equal(load({LAB_FAST:'1',LAB_IKERNEL_V31:'1',LAB_IKERNEL_V30:'1'})['ikernel-system'],'ikernel-0.3.1-v31');
  assert.equal(load({LAB_FAST:'1',LAB_IKERNEL_V30:'1'})['ikernel-system'],'ikernel-0.3.1-v30');
  assert.throws(()=>load({LAB_IKERNEL_V31:'1'}),/LAB_IKERNEL_V31 requires LAB_FAST=1/);
  assert.throws(()=>load({LAB_LEAN:'3'}),/Unsupported LAB_LEAN/);
  assert.equal(load({LAB_LEAN:'2',LAB_JETSAM:'1'}).kwbox,'kwbox');

  const line=start=>serverSrc.split('\n').find(l=>l.trim().startsWith(start));
  assert.ok(line('const counters=').includes("'v31stats'")&&!line('const counters=').includes("'v31'"));
  const budget=line('const builtBudget=');
  const at262144=budget.slice(0,budget.lastIndexOf('?262144'));
  assert.ok(["'v31'","'v31dev'","'v31stats'"].every(name=>at262144.slice(at262144.lastIndexOf('[')).includes(name)));

  // Define defaults & toggles
  for(const name of ['LAB_TOUCH_PHASE_STEER','LAB_METAL_OVERDRAW_CULL','LAB_IKERNEL_V31','LAB_JETSAM']){
    assert.deepEqual([{},{[name]:'0'},{[name]:'1'}].map(v=>defined(name,v)),['false','false','true'],name);
  }
  assert.deepEqual([{},{LAB_JIT_SEED_MIGRATE:'0'},{LAB_JIT_SEED_MIGRATE:'1'}].map(v=>defined('LAB_JIT_SEED_MIGRATE',v)),['true','false','true']);
  assert.deepEqual([{},{LAB_LEAN:'0'},{LAB_LEAN:'1'},{LAB_LEAN:'2'}].map(v=>defined('LAB_LEAN',v)),['0','0','1','2']);
});

async function runWorkerSandbox(flags={},options={}){
  const events=[],timers=new Map(),self={addEventListener(){}},file={size:4096,slice:()=>Uint8Array.of(0x53,0xef).buffer};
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
    createKernel:async()=>({memoryMiB:3840,stats:()=>({cpus:16}),exited:new Promise(()=>{}),kernel:{holdForCommit(){}},snapshot:async()=>{}}),
    loadOpfsCheckpoint:async()=>({cpus:16,memoryMiB:3840,diskStates:[{},{},{}],snapshot:{}}),
    async connect(current,device,emit,ready){device.display={};ready(push);},closeCheckpointPool(){},...flags};
  vm.runInNewContext(workerSrc.slice(workerSrc.indexOf('const reader=')),sandbox);
  await sandbox.start({files:[null,file,file],system:true,backend:'unkernel',rounds:1,resumeSaved:true,
    binaries:{ikernel:asset,probe:asset,kwbox:asset,kernel:asset},...options});
  assert.deepEqual(events.filter(e=>e.type==='error'),[]);
  return {gpu,opts:sandbox.opts,sandbox,events,
    async advance(ms){now+=ms;for(const [id,t] of [...timers])if(t.at<=now){timers.delete(id);t.fn();}await sleep(0);}};
}

test('worker.mjs forwards LAB_METAL_OVERDRAW_CULL, LAB_JIT_SEED_MIGRATE, ikernelV31Args, and v31 doorbell',async()=>{
  // Default: overdrawCull=false, seedMigrate=true
  const def=await runWorkerSandbox();
  assert.equal(def.gpu.overdrawCull,false);
  assert.equal(def.opts.seedMigrate,true);
  assert.equal(def.sandbox.ikernelV31Args(false),'');

  // Explicit toggles via build-time defines and runtime overrides
  const on=await runWorkerSandbox({LAB_METAL_OVERDRAW_CULL:true,LAB_JIT_SEED_MIGRATE:false,LAB_IKERNEL_V31:true,LAB_LEAN:1,LAB_JETSAM:true});
  assert.equal(on.gpu.overdrawCull,true);
  assert.equal(on.opts.seedMigrate,false);
  assert.equal(on.sandbox.ikernelV31Args(false),' --lean --jetsam');
  assert.equal(on.sandbox.ikernelV31Args(true),'','alternate stock ikernel never gets v31 CLI flags');

  const minLean=await runWorkerSandbox({LAB_LEAN:2,LAB_JETSAM:false});
  assert.equal(minLean.sandbox.ikernelV31Args(false),' --lean=minimal');

  const rt=await runWorkerSandbox({LAB_METAL_OVERDRAW_CULL:false,LAB_JIT_SEED_MIGRATE:true},{overdrawCull:'1',seedMigrate:'0'});
  assert.equal(rt.gpu.overdrawCull,true);
  assert.equal(rt.opts.seedMigrate,false);

  // Instant Boot doorbell works for v31/v31dev/v31stats
  for(const LAB_ENGINE of ['v31','v31dev','v31stats']){
    let bells=0;
    const r=await runWorkerSandbox({LAB_ENGINE,jitModules:{ringInstantReenter(){bells++;return true;}}});
    await r.advance(3000);
    assert.equal(bells,1,LAB_ENGINE+' doorbell');
    assert.equal(r.events.findLast(e=>e.type==='vm').value.reenterPath,'doorbell');
  }
});

test('relay/build.mjs declares verified Tabphone v31 active release defaults',()=>{
  for(const expected of [
    "LAB_ENGINE:'v31'",
    "LAB_IKERNEL_V30:'0'",
    "LAB_IKERNEL_V31:'1'",
    "LAB_LEAN:'1'",
    "LAB_JETSAM:'1'",
    "LAB_TOUCH_PHASE_STEER:'0'",
    "LAB_JIT_SEED_MIGRATE:'1'",
    "LAB_METAL_OVERDRAW_CULL:'0'",
    "LAB_VERSION:'v31'",
  ]){
    assert.ok(buildSrc.includes(expected),'relay/build.mjs declares '+expected);
  }
});
