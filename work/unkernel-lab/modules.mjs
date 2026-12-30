// SPDX-License-Identifier: AGPL-3.0-only
import {REGION,isRegion,stampOf} from './jit-emitter.mjs';
import {colorWasmModule,dummiesFor} from './wasm-coloring.mjs';
// One statistics row per CPU, plus a bounded fingerprint table shared by
// the workers. Fingerprints measure opportunities, never identify code.
const stride=20, base=16*stride*4, slots=1<<18;
export let shared;
let counts, table, cpu, limit, total=0;
let jitWorkers=[], asyncPorts=[], asyncInstaller=null, asyncInFlight=0, bootSettled=false;
let yieldView=null, cpu0YieldView=null, bgYieldView=null, touchTimer=null, animTimer=null, animActive=false, fastAnimTimer=null, fastAnimActive=false, fastAnimStreak=0, panelReady=false, lastFrameAt=0, jitThreshView=null, jitUiThreshView=null, jitReadyView=null, pageHeatView=null;
let jitBootThreshold=0, jitUiThreshold=0, jitIdleThreshold=0, jitUiAtPanel=false, jitWakeEnabled=false, pageHeatThresh=0, touchYieldUs=6000, animYieldUs=6000, cpu0TouchYieldUs=1000, cpu0IdleYieldUs=4000, bgTouchYieldUs=20000;
let directRamTarget=null, directRamBuffer=null, directRamEvictGen=null, directRamMemory=null;
const cache=new Map(),peers=new Map(),recorded=new Map(),prewarmOrder=[]; // recorded: key -> times used
// One buffer shared with the jit-workers. First these counters (a name ending in Ms or Ns holds
// thousandths), then what runs in each UI CPU's table slots: [gen, slot, id], gen 0 = nothing compiled.
// jit-worker hands out one id per exact byte string, because a fingerprint must never identify code.
export const jitCounters=['livePacksBuilt','livePackRegions','livePackSwaps','livePackSkippedStale','livePackRepacks','turbofanPretiered','turbofanPretierMs','dedupHits','packProbeSoloNs','packProbePackedNs',
  'opfsLoadedUnique','opfsUniqueHits','opfsBytesWritten','tfBeforeInstall','tfHeld','tfHeldCapped','tfHeldMs',
  'coloredModules','coloredDummiesTotal','colorSkipped','tfUiWaited','tfUiPromoted','tfUiCapped','tfUiWaitMs','bgBootDeferred','opfsMigrated',
  'tfActivePromoted','tfActiveMs','tfActivePreempted','fgPrioServed','bgDeferred','opfsWritesDeferred','opfsFlushCount'];
export const liveHeader=256, liveSlots=8192, liveCpus=12;
let slotView=null, liveCounters=null, lastEntry=null, asyncSwapper=null, asyncFailer=null;
const slotKeys=new Map();

export function setDirectRamTarget(link){
  directRamTarget=link||null;
  if(directRamTarget&&directRamBuffer&&directRamEvictGen){
    directRamTarget.attachDirectRam?.(directRamBuffer,directRamEvictGen,directRamMemory);
  }
}
export function attachDirectRamSource(buffer,evictGenView,wasmMemory=null){
  directRamBuffer=buffer||null;
  directRamEvictGen=evictGenView||null;
  directRamMemory=wasmMemory||null;
  if(directRamTarget){
    directRamTarget.attachDirectRam?.(directRamBuffer,directRamEvictGen,directRamMemory);
  }
}

// LAB_JIT_FG_PRIO: CPU 0 runs the display and the devices, 2..11 the UI. Daemons run on the others.
export function foregroundCpu(id){
  return id===0||id>=2&&id<=11;
}
export function shardForKey(key,numShards){
  if(numShards<=1)return 0;
  return Number((key>>4n)&BigInt(numShards-1));
}
function syncYieldWord(){
  const activeTouch=isTouchActive();
  if(shared?.touchActive&&shared.touchActive.length>1){
    Atomics.store(shared.touchActive,1,(bootSettled&&fastAnimActive)?1:0);
  }
  if(yieldView){
    const target=activeTouch?touchYieldUs:(bootSettled&&animActive)?animYieldUs:20000;
    Atomics.store(yieldView,0,target);
  }
  if(cpu0YieldView){
    const target=(activeTouch||(bootSettled&&animActive))?cpu0TouchYieldUs:bootSettled?cpu0IdleYieldUs:20000;
    Atomics.store(cpu0YieldView,0,target);
  }
  if(bgYieldView){
    const target=(activeTouch||(bootSettled&&animActive))?bgTouchYieldUs:20000;
    Atomics.store(bgYieldView,0,target);
  }
}
export function attachYieldWord(view){
  yieldView=view;
  syncYieldWord();
}
export function attachCpu0YieldWord(view){
  cpu0YieldView=view;
  syncYieldWord();
}
export function attachBgYieldWord(view){
  bgYieldView=view;
  syncYieldWord();
}
export function isAnimActive(){
  return animActive;
}
export function notifyDisplayFrame(now=performance.now()){
  const dt=lastFrameAt?now-lastFrameAt:Infinity;
  lastFrameAt=now;
  // Track true >=18 fps UI motion (dt <= 55 ms, >=2 consecutive frames) separately
  // from 10 Hz Home Screen Clock icon ticks (dt ~ 100 ms) so background JIT
  // packing/TurboFan promotion pauses cleanly during unlock/scroll animations
  // without stalling on the idle Home Screen.
  if(dt<=55){
    if(++fastAnimStreak>=2){
      if(!fastAnimActive){
        fastAnimActive=true;
        syncYieldWord();
      }
      if(fastAnimTimer)clearTimeout(fastAnimTimer);
      fastAnimTimer=setTimeout(()=>{
        fastAnimTimer=null;
        fastAnimActive=false;
        fastAnimStreak=0;
        syncYieldWord();
      },350);
    }
  }else{
    fastAnimStreak=0;
  }
  if(!yieldView&&!cpu0YieldView)return;
  // Ignore 1 Hz idle Home Screen clock hand (dt ~ 1000 ms); activate only when
  // consecutive frames arrive faster than ~3.3 FPS (<= 300 ms apart).
  if(dt<=300){
    if(!animActive){
      animActive=true;
      syncYieldWord();
    }
    if(animTimer)clearTimeout(animTimer);
    animTimer=setTimeout(()=>{
      animTimer=null;
      animActive=false;
      syncYieldWord();
    },600);
  }
}
export function attachJitThresholdWord(view){
  jitThreshView=view;
  if(jitThreshView&&jitBootThreshold>=64)Atomics.store(jitThreshView,0,jitBootThreshold|0);
}
export function attachJitUiThresholdWord(view){
  jitUiThreshView=view;
  if(jitUiThreshView){
    const initial=panelReady&&jitUiAtPanel&&jitUiThreshold>=64?jitUiThreshold:jitBootThreshold>=64?jitBootThreshold:262144;
    Atomics.store(jitUiThreshView,0,initial|0);
  }
}
export function attachPageHeatWord(view){
  pageHeatView=view;
  if(pageHeatView)Atomics.store(pageHeatView,0,(pageHeatThresh===1||(bootSettled&&pageHeatThresh>=2))?(pageHeatThresh|0):0);
}
export function setPageHeatThreshold(thresh){
  if(pageHeatView)Atomics.store(pageHeatView,0,(thresh===1||thresh>=2)?(thresh|0):0);
}
export function setJitThreshold(thresh){
  if(thresh<64)return;
  if(jitUiThreshView)Atomics.store(jitUiThreshView,0,thresh|0);
  else if(jitThreshView)Atomics.store(jitThreshView,0,thresh|0);
}
export function attachJitReadyWord(view){
  jitReadyView=view;
  if(jitReadyView&&jitWakeEnabled){
    for(const w of jitWorkers){
      try{w.postMessage({t:'attach-ready',buffer:jitReadyView.buffer,byteOffset:jitReadyView.byteOffset});}catch{}
    }
  }
}
// v27 Linux doorbell (TP_BELL_REENTER = bit 16): ask every task to leave and
// re-enter user_mode_loop() on its next kernel exit so Instant Boot runs on
// TurboFan-compiled kernel code with zero -EINTR and zero task parking.
export function ringInstantReenter(){
  if(!jitReadyView||jitReadyView.length<32)return false;
  Atomics.or(jitReadyView,0,16);
  const word=Atomics.load(jitReadyView,16)>>>2;
  if(word){
    const ram=new Int32Array(jitReadyView.buffer);
    if(word<ram.length){
      Atomics.or(ram,word,1<<27);
      Atomics.notify(ram,word);
    }
  }
  return true;
}
export function notifyPanelReady(){
  panelReady=true;
  syncYieldWord();
  if(jitUiAtPanel&&jitUiThreshold>=64)setJitThreshold(jitUiThreshold);
}
export function isTouchActive(){
  return !!(shared?.touchActive&&Atomics.load(shared.touchActive,0));
}
export function setTouchActive(active,holdMs=1500,sustainedDrag=false){
  if(!shared?.touchActive)return;
  if(touchTimer){clearTimeout(touchTimer);touchTimer=null;}
  if(active){
    Atomics.store(shared.touchActive,0,1);
    syncYieldWord();
    if(jitUiThreshold>=64){
      const tapThresh=jitIdleThreshold>=64?Math.min(jitIdleThreshold,jitUiThreshold*2):jitUiThreshold*2;
      setJitThreshold(sustainedDrag?jitUiThreshold:tapThresh);
    }
  }else if(holdMs>0){
    touchTimer=setTimeout(()=>{
      touchTimer=null;
      Atomics.store(shared.touchActive,0,0);
      syncYieldWord();
      if(jitIdleThreshold>=64)setJitThreshold(jitIdleThreshold);
    },holdMs);
  }else{
    Atomics.store(shared.touchActive,0,0);
    syncYieldWord();
    if(jitIdleThreshold>=64)setJitThreshold(jitIdleThreshold);
  }
}

// LAB_MODULE_COLOR_UI_ONLY leaves what only these CPUs ask for as it is: 12 to 15 run the daemons.
export const firstBgCpu=12;
// LAB_MODULE_COLORING: the bytes to compile for a region, with as many functions added as its key says. Every cache
// keeps the bytes the region came with, and shares the module. colorSkipped: modules that could not be read.
export function colorModule(bytes,key,mod,counters){
  if(!mod)return bytes;
  const count=(name,n)=>Atomics.add(counters,jitCounters.indexOf(name),n);
  const n=dummiesFor(key,mod),out=colorWasmModule(bytes,n);
  if(out===bytes)count('colorSkipped',1);
  else{count('coloredModules',1);count('coloredDummiesTotal',n);}
  return out;
}
// The same for a region that this CPU compiles itself.
function colorHere(bytes,key){
  return colorModule(bytes,key,shared.colorUiOnly&&cpu>=firstBgCpu?0:shared.colorMod,liveCounters);
}
function remember(key,entry){
  if(!limit||entry.bytes.length>limit)return;
  const maxEntries=limit>=(16<<20)?24576:limit>=(8<<20)?8192:limit>=(1<<20)?4096:256;
  if(cache.has(key)){total-=cache.get(key).bytes.length;cache.delete(key);}
  while(total+entry.bytes.length>limit||cache.size>=maxEntries){
    const first=cache.keys().next().value;
    total-=cache.get(first).bytes.length;cache.delete(first);
  }
  cache.set(key,entry);
  total+=entry.bytes.length;
}
function offer(peer,entry){
  // A CPU can sleep inside wasm. Never accumulate an unbounded inbox.
  if(peer.outstanding>=(limit>=(1<<20)?64:12))return false;
  try{
    peer.port.postMessage(entry);
    peer.outstanding++;counts[7]++;
    return true;
  }catch{counts[10]++;return false;}
}
function dripPrewarm(peer){
  while(peer.prewarmIdx<prewarmOrder.length){
    const entry=cache.get(prewarmOrder[peer.prewarmIdx]);
    if(!entry){peer.prewarmIdx++;continue;}
    if(!offer(peer,entry))break;
    peer.prewarmIdx++;
  }
}
function listen(id,port){
  const peer={port,outstanding:0,prewarmIdx:0};
  peers.set(id,peer);
  port.onmessage=({data})=>{
    if(data===null){
      peer.outstanding=Math.max(0,peer.outstanding-1);
      if(cpu===0&&peer.prewarmIdx<prewarmOrder.length)dripPrewarm(peer);
      return;
    }
    port.postMessage(null);
    const {key,bytes,module}=data;
    if(!(module instanceof WebAssembly.Module)||!(bytes instanceof Uint8Array)||bytes.length>limit)return;
    const existing=cache.get(key);
    if(existing)return;
    const entry={key,bytes,module,remote:true};
    remember(key,entry);
    counts[8]++;
    if(cpu===0&&!isTouchActive()&&!isAnimActive())for(const [other,p] of peers)if(other!==id)offer(p,entry);
  };
  port.onmessageerror=()=>{counts[10]++;};
  if(cpu===0&&prewarmOrder.length)dripPrewarm(peer);
}
function listenAsync(port,shard=0){
  asyncPorts[shard]=port;
  port.onmessage=({data})=>{
    if(!data)return;
    if(data.t==='prewarm-batch'&&Array.isArray(data.items)){
      for(const item of data.items){
        const {key,bytes,module,exportName='f',id}=item;
        if(!(module instanceof WebAssembly.Module)||!(bytes instanceof Uint8Array)||bytes.length>limit)continue;
        if(cache.has(key))continue;
        const entry={key,bytes,module,exportName,remote:true,id,opfs:!data.cluster};
        remember(key,entry);
        if(cpu===0&&!shared?.asyncJit)prewarmOrder.push(key);
        counts[data.cluster?19:15]++;
      }
      if(cpu===0&&!shared?.asyncJit)for(const p of peers.values())dripPrewarm(p);
      return;
    }
    if(data.t==='compile-error'){
      asyncInFlight=Math.max(0,asyncInFlight-1);
      asyncFailer?.(data.slot,data.gen);
      return;
    }
    if(data.t==='liveSuperSwap'){
      const {module,items,regions}=data;
      if(!(module instanceof WebAssembly.Module))return;
      const swapped=asyncSwapper?asyncSwapper(items,module):0;
      // The next install of the same bytes takes the pack too. Key and bytes stay as they were.
      for(const {key,id,exportName} of regions){
        const old=cache.get(key);
        if(old&&old.id===id){old.module=module;old.exportName=exportName;}
      }
      Atomics.add(liveCounters,jitCounters.indexOf('livePackSwaps'),swapped);
      Atomics.add(liveCounters,jitCounters.indexOf('livePackSkippedStale'),items.length-swapped);
      return;
    }
    if(data.t==='compiled-super'){
      const {module,items}=data;
      if(!Array.isArray(items))return;
      asyncInFlight=Math.max(0,asyncInFlight-items.length);
      if(!(module instanceof WebAssembly.Module)){
        for(const {slot,gen} of items)asyncFailer?.(slot,gen);
        return;
      }
      counts[16]++;
      counts[17]+=items.length;
      for(const item of items){
        const {slot,gen,key,bytes,exportName='f',other,cached,id}=item;
        if(cached){
          counts[4]++;
          counts[9]++;
        }
        if(limit&&bytes instanceof Uint8Array&&bytes.length<=limit){
          const entry={key,bytes,module,exportName,remote:!!cached,id};
          remember(key,entry);
          if(other&&!shared?.asyncJit)for(const p of peers.values())offer(p,entry);
        }
        if(asyncInstaller&&asyncInstaller(slot,gen,module,exportName)){
          counts[14]++;
          noteSlot(slot,gen,item);
        }
      }
      return;
    }
    if(data.t==='compiled'){
      asyncInFlight=Math.max(0,asyncInFlight-1);
      const {slot,gen,key,bytes,module,exportName='f',other,hot,cached,id,opfs}=data;
      if(!(module instanceof WebAssembly.Module)){
        asyncFailer?.(slot,gen);
        return;
      }
      if(cached){
        counts[4]++;
        counts[9]++;
      }
      if(opfs)counts[18]++;
      if(limit&&bytes instanceof Uint8Array&&bytes.length<=limit){
        const entry={key,bytes,module,exportName,remote:!!cached,id,opfs};
        remember(key,entry);
        // When asyncJit is active, jit-worker handles deduplication + off-CPU-0
        // selective UI-cluster broadcast so CPU 0 (WebGPU/display) is never
        // flooded by 15-way WebAssembly.Module structured-clones.
        if(other&&!shared?.asyncJit)for(const p of peers.values())offer(p,entry);
      }
      if(asyncInstaller&&asyncInstaller(slot,gen,module,exportName)){
        counts[14]++;
        noteSlot(slot,gen,data);
      }
    }
  };
  // An answer that cannot be read does not say which slot it was for, so none waits any longer.
  port.onmessageerror=()=>{asyncInFlight=0;counts[10]++;asyncFailer?.();};
}
export function attachAsyncInstaller(fn,swap=null,fail=null){
  asyncInstaller=fn;
  asyncSwapper=swap;
  asyncFailer=fail;
  // A new JitHost starts with empty slots and counts generations from 1 again.
  slotView?.fill(0);
  slotKeys.clear();
}
// Publish what a table slot runs now. Without an entry: what compileOrDefer last returned. The
// generation goes last, so a reader never pairs a new generation with old code.
export function noteSlot(slot,gen,entry=lastEntry){
  if(!slotView)return;
  if(gen)slotKeys.set(slot,entry.key);else slotKeys.delete(slot);
  const i=(slot&(liveSlots-1))*3;
  slotView[i+1]=slot;
  slotView[i+2]=gen&&entry.id||0;
  Atomics.store(slotView,i,gen);
}
export function slotKey(slot){
  return slotKeys.get(slot);
}
export function notifyBootSettled(){
  bootSettled=true;
  syncYieldWord();
  if(jitIdleThreshold>=64)setJitThreshold(jitIdleThreshold);
  else if(jitUiThreshold>=64)setJitThreshold(jitUiThreshold);
  if(pageHeatThresh>=2)setPageHeatThreshold(pageHeatThresh);
  for(const w of jitWorkers){
    try{w.postMessage({t:'boot-settled'});}catch{}
  }
}
// Write every region and profile entry still queued to OPFS now: at a checkpoint, or when the page may be
// about to go away.
export function notifyOpfsFlush(){
  for(const w of jitWorkers){
    try{w.postMessage({t:'flush'});}catch{}
  }
}
// Only the owning kernel worker and its dedicated CPU threads have these
// ports. No global broadcast channel, no persisted or networked code.
export function initWorker(w,init){
  const transfer=[];
  const payload={...init,modules:shared};
  if(shared?.share){
    const {port1,port2}=new MessageChannel();
    peers.get(init.cpu)?.port.close();
    listen(init.cpu,port1);
    payload.jitPort=port2;
    transfer.push(port2);
  }
  if(jitWorkers.length){
    const ports=[];
    for(const worker of jitWorkers){
      const {port1,port2}=new MessageChannel();
      worker.postMessage({t:'attach',cpu:init.cpu,port:port1},[port1]);
      ports.push(port2);
      transfer.push(port2);
    }
    payload.jitAsyncPorts=ports;
    payload.jitAsyncPort=ports[0];
  }
  w.postMessage(payload,transfer);
}
export function monitor(state,id,port,aPort){
  shared=state;
  if(!state)return;
  cpu=id;
  limit=state.limit;
  counts=new Uint32Array(state.buffer,stride*4*id,stride);
  table=new BigUint64Array(state.buffer,base);
  liveCounters=state.jitLive?new Int32Array(state.jitLive,0,jitCounters.length):null;
  slotKeys.clear();
  slotView=state.jitLive?.byteLength>liveHeader&&id>=2&&id<liveCpus?new Int32Array(state.jitLive,liveHeader+id*liveSlots*12,liveSlots*3):null;
  if(port)listen(0,port);
  asyncPorts=[];
  const list=Array.isArray(aPort)?aPort:aPort?[aPort]:[];
  for(let i=0;i<list.length;i++)if(list[i])listenAsync(list[i],i);
}
export function beginModules(limit,share=false,words=false,phased=false,opts={}){
  bootSettled=false;
  recorded.clear();
  if(animTimer){clearTimeout(animTimer);animTimer=null;}
  if(fastAnimTimer){clearTimeout(fastAnimTimer);fastAnimTimer=null;}
  animActive=false;
  fastAnimActive=false;
  fastAnimStreak=0;
  panelReady=false;
  lastFrameAt=0;
  jitBootThreshold=Number(opts.jitBootThreshold||0);
  jitUiThreshold=Number(opts.jitUiThreshold||0);
  jitIdleThreshold=Number(opts.jitIdleThreshold||0);
  jitUiAtPanel=!!opts.jitUiAtPanel;
  jitWakeEnabled=!!(opts.jitWake||opts.eventYield);
  pageHeatThresh=Number(opts.pageHeatThresh||0);
  touchYieldUs=Math.min(20000,Math.max(1000,Number(opts.touchYieldUs||6000)));
  animYieldUs=opts.animYieldUs>0?Math.min(20000,Math.max(1000,Number(opts.animYieldUs))):touchYieldUs;
  cpu0TouchYieldUs=Math.min(20000,Math.max(500,Number(opts.cpu0TouchYieldUs||1000)));
  cpu0IdleYieldUs=Math.min(20000,Math.max(500,Number(opts.cpu0IdleYieldUs||4000)));
  bgTouchYieldUs=Math.min(20000,Math.max(500,Number(opts.bgTouchYieldUs||20000)));
  const phase=phased?new Int32Array(new SharedArrayBuffer(4)):null;
  const touchActive=new Int32Array(new SharedArrayBuffer(8));
  const asyncJit=!!opts.asyncJit;
  const asyncMinBytes=Number.isFinite(opts.asyncMinBytes)?opts.asyncMinBytes:2048;
  const asyncTouchMinBytes=Number.isFinite(opts.asyncTouchMinBytes)&&opts.asyncTouchMinBytes>0?opts.asyncTouchMinBytes:asyncMinBytes;
  const opfsJit=!!opts.opfsJit;
  const opfsProfile=opfsJit&&!!opts.opfsJitProfile;
  const seedMigrate=opts.seedMigrate!==false;
  const offvcpuEmit=!!(asyncJit&&opts.offvcpuEmit);
  const eventYield=!!opts.eventYield;
  const reqShards=Number(opts.jitWorkers||1);
  const numShards=reqShards>=4?4:reqShards>=2?2:1;
  const {tfBeforeInstall=false,tfInstallCapMs=50,tfFreshCapMs=tfInstallCapMs}=opts;
  const live=asyncJit&&opts.live?{...opts.live,tfBeforeInstall,tfInstallCapMs,tfFreshCapMs,
    tfActiveTierup:!!opts.tfActiveTierup,
    tfActiveBudgetMs:Number.isFinite(opts.tfActiveBudgetMs)?opts.tfActiveBudgetMs:3,
    tfActivePaceMs:Number.isFinite(opts.tfActivePaceMs)?opts.tfActivePaceMs:8,
    tfUiWait:!!opts.tfUiWait,
    tfUiCapMs:Number.isFinite(opts.tfUiCapMs)?opts.tfUiCapMs:20,
    tfUiCalls:Number.isFinite(opts.tfUiCalls)?opts.tfUiCalls:3000,
    tfUiSliceMs:Number.isFinite(opts.tfUiSliceMs)?opts.tfUiSliceMs:4}:null;
  const bgBootSkip=asyncJit&&!!opts.bgBootSkipCompile;
  const colorMod=opts.moduleColoring?Math.min(64,Math.max(1,Math.floor(opts.moduleColorMod)||64)):0;
  const colorUiOnly=!!opts.moduleColorUiOnly;
  const colorMaxMerge=Number.isFinite(opts.moduleColorMaxMerge)?opts.moduleColorMaxMerge:4;
  const fgPrio=asyncJit&&!!opts.fgPrio;
  const emitterStamps=offvcpuEmit?new Int32Array(new SharedArrayBuffer(4*numShards)):null;
  const state={
    buffer:new SharedArrayBuffer(base+8*slots),
    jitLive:live||opfsJit||colorMod?new SharedArrayBuffer(liveHeader+(!live||live.pack==='0'?0:liveCpus*liveSlots*12)):null,
    limit,
    share:share&&!!limit,
    words,
    phase,
    touchActive,
    asyncJit,
    asyncMinBytes,
    asyncTouchMinBytes,
    opfsJit,
    opfsProfile,
    seedMigrate,
    offvcpuEmit,
    emitterStamps,
    fgPrio,
    bgBootSkip,
    colorMod,
    colorUiOnly,
    jitWorkers:(asyncJit||opfsJit)?numShards:0,
  };
  const aPorts=[];
  for(const w of jitWorkers)try{w.terminate();}catch{}
  jitWorkers=[];
  if((asyncJit||opfsJit)&&typeof Worker==='function'){
    try{
      for(let s=0;s<numShards;s++){
        const w=new Worker(new URL('./jit-worker.js',import.meta.url),{type:'module'});
        const {port1,port2}=new MessageChannel();
        w.postMessage({
          t:'init',
          shard:s,
          numShards,
          port:port1,
          opfsJit,
          opfsProfile,
          seedMigrate,
          cacheBytes:limit,
          superMerge:opts.superMerge!==false,
          proactiveCluster:opts.proactiveCluster!==false,
          offThreadWarm:opts.offThreadWarm!==false,
          bootSuperWaitMs:Number.isFinite(opts.bootSuperWaitMs)?opts.bootSuperWaitMs:2,
          postSuperWaitMs:Number.isFinite(opts.postSuperWaitMs)?opts.postSuperWaitMs:0,
          maxConcurrentHiPost:Number.isFinite(opts.maxConcurrentHiPost)?opts.maxConcurrentHiPost:8,
          loTouchPause:!!opts.loTouchPause,
          superBackpressure:!!opts.superBackpressure,
          live,
          jitLive:state.jitLive,
          eventYield,
          offvcpuEmit,
          fgPrio,
          opfsFgDefer:opfsJit&&!!opts.opfsFgDefer,
          bgBootSkip,
          colorMod,
          colorUiOnly,
          colorMaxMerge,
          emitterStamps:emitterStamps?emitterStamps.buffer:null,
          touchActive:touchActive.buffer,
          engineDigest:opfsJit?(opts.engineDigest||''):'',
          maxBytes:opts.opfsJitMaxBytes||Math.min(Math.max(limit||0,24*1024*1024),32*1024*1024),
        },[port1]);
        jitWorkers.push(w);
        aPorts.push(port2);
      }
    }catch{
      for(const w of jitWorkers)try{w.terminate();}catch{}
      jitWorkers=[];
      aPorts.length=0;
      state.asyncJit=false;
      state.opfsJit=false;
      state.jitWorkers=0;
    }
  }
  monitor(state,0,null,aPorts);
}
// kwemu samples host compile cost only after a successful translation.
// Request its existing 2x budget while booting. On the first touch, let
// the normal feedback take over independently on every CPU. No change
// to live code, timekeeping or the progress of previously decoded blocks.
export function phaseCost(normal){
  if(!shared?.phase)return normal;
  const active=Atomics.load(shared.phase,0);
  Atomics.add(counts,active?12:11,1);
  return active?normal:2;
}
export function firstContact(){
  return !!shared?.phase&&Atomics.exchange(shared.phase,0,1)===0;
}
function equal(a,b){
  if(a.length!==b.length)return false;
  let i=0;
  if(shared.words){
    const av=new DataView(a.buffer,a.byteOffset,a.byteLength),bv=new DataView(b.buffer,b.byteOffset,b.byteLength);
    for(;i+4<=a.length;i+=4)if(av.getUint32(i,true)!==bv.getUint32(i,true))return false;
  }
  for(;i<a.length;i++)if(a[i]!==b[i])return false;
  return true;
}
function fingerprint(bytes){
  let a=2166136261,b=bytes.length,i=0;
  if(shared.words){
    // The aligned and unaligned cases use the same fingerprint. Fold
    // the high bits down before indexing the shared fingerprint table.
    const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    for(;i+4<=bytes.length;i+=4){
      const x=v.getUint32(i,true);
      a=Math.imul(a^x,16777619);
      b=Math.imul(b^x,0x9e3779b1);
    }
    a^=a>>>16;b^=b>>>16;
  }
  for(;i<bytes.length;i++){
    a=Math.imul(a^bytes[i],16777619);
    b=Math.imul(b^bytes[i],0x9e3779b1);
  }
  return {a,key:(BigInt(a>>>0)<<32n)|BigInt(b>>>4)<<4n};
}
// Tell the jit-worker that this CPU uses a region: once, or with the profile after 1, 2, 4, 8... uses, so that
// hot code costs no message per use. It has the bytes of every region it sent, which then carry an id.
function maybeRecord({key,bytes,id}){
  if(!shared?.opfsJit||!asyncPorts.length||bytes.length<64||bytes.length>65536)return;
  const n=(recorded.get(key)??0)+1;
  if(n===1?recorded.size>=10240:!shared.opfsProfile)return;
  recorded.set(key,n);
  if(n&(n-1))return;
  try{asyncPorts[shardForKey(key,asyncPorts.length)]?.postMessage({t:'record',key,uses:Math.ceil(n/2),...id?{id}:{bytes}});}catch{}
}
export function compile(bytes,owned=false){
  if(!counts)return new WebAssembly.Module(bytes);
  const t=performance.now();
  const {a,key}=fingerprint(bytes);
  const prev=Atomics.exchange(table,a&(slots-1),key|BigInt(cpu));
  const duplicate=!!prev&&prev>>4n===key>>4n;
  const other=duplicate&&Number(prev&15n)!==cpu;
  counts[0]++;counts[1]+=bytes.length;
  if(duplicate)counts[other?3:2]++;
  if(limit){
    const old=cache.get(key);
    if(old&&equal(old.bytes,bytes)){
      counts[4]++;
      if(old.remote)counts[9]++;
      if(old.opfs)counts[18]++;
      cache.delete(key);cache.set(key,old);
      maybeRecord(old);
      counts[5]+=Math.round((performance.now()-t)*1000);
      return old.module;
    }
  }
  const start=performance.now();
  counts[5]+=Math.round((start-t)*1000);
  const module=new WebAssembly.Module(colorHere(bytes,key));
  counts[6]+=Math.round((performance.now()-start)*1000);
  const keep=shared.words&&owned&&bytes.buffer instanceof ArrayBuffer&&bytes.byteLength===bytes.buffer.byteLength;
  const keptBytes=keep?bytes:bytes.slice();
  if(limit&&bytes.length<=limit){
    // The SMP adapter already isolated a fresh, complete copy. Never
    // retain a view into mutable kernel memory or the whole guest.
    const entry={key,bytes:keptBytes,module};
    remember(key,entry);
    if(other)for(const peer of peers.values())offer(peer,entry);
  }
  if(duplicate||keptBytes.length>=6144)maybeRecord({key,bytes:keptBytes});
  return module;
}
export function compileOrDefer(bytes,owned,slot,gen,flags=0){
  const region=!!(flags&REGION)||isRegion(bytes);
  if(!counts)return region?false:new WebAssembly.Module(bytes);
  const t=performance.now();
  const {a,key}=fingerprint(bytes);
  const prev=Atomics.exchange(table,a&(slots-1),key|BigInt(cpu));
  const duplicate=!!prev&&prev>>4n===key>>4n;
  const other=duplicate&&Number(prev&15n)!==cpu;
  counts[0]++;counts[1]+=bytes.length;
  if(duplicate)counts[other?3:2]++;
  if(limit){
    const old=cache.get(key);
    if(old&&equal(old.bytes,bytes)){
      counts[4]++;
      if(old.remote)counts[9]++;
      if(old.opfs)counts[18]++;
      cache.delete(key);cache.set(key,old);
      maybeRecord(old);
      counts[5]+=Math.round((performance.now()-t)*1000);
      lastEntry=old;
      return old.exportName&&old.exportName!=='f'?{module:old.module,exportName:old.exportName}:old.module;
    }
  }
  const shard=asyncPorts.length?shardForKey(key,asyncPorts.length):0;
  const targetPort=asyncPorts.length?asyncPorts[shard]:null;
  const rawMinBytes=isTouchActive()?shared.asyncTouchMinBytes:shared.asyncMinBytes;
  const minBytes=region?Math.max(64,Math.floor(rawMinBytes/5)):rawMinBytes;
  const emitterReady=!region||(shared.emitterStamps&&bytes.length>=8&&(Atomics.load(shared.emitterStamps,shard)>>>0)===stampOf(bytes));
  // What a background CPU has waiting for the end of the boot must not send the rest to the compiler on its own thread.
  const room=asyncInFlight<128||shared.bgBootSkip&&cpu>=firstBgCpu;
  if(shared.asyncJit&&targetPort&&asyncInstaller&&emitterReady&&bytes.length>=minBytes&&room){
    const keep=shared.words&&owned&&bytes.buffer instanceof ArrayBuffer&&bytes.byteLength===bytes.buffer.byteLength;
    const keptBytes=keep?bytes:bytes.slice();
    const lookupMs=performance.now()-t; // as in v29, without what postMessage takes
    const hot=duplicate||keptBytes.length>=(region?1200:6144);
    let sent=true;
    try{
      targetPort.postMessage({t:'compile',slot,gen,key,bytes:keptBytes,hot,other,keep:!!(flags&2),...shared.fgPrio&&{fg:foregroundCpu(cpu)}},[keptBytes.buffer]);
    }catch{sent=false;} // Nothing was sent or transferred, and no answer will come: go on as without a jit-worker.
    if(sent){
      counts[5]+=Math.round(lookupMs*1000);
      counts[13]++;
      asyncInFlight++;
      noteSlot(slot,0);
      return null;
    }
  }
  if(region){
    counts[0]--;counts[1]-=bytes.length;
    counts[5]+=Math.round((performance.now()-t)*1000);
    return false;
  }
  const keep=shared.words&&owned&&bytes.buffer instanceof ArrayBuffer&&bytes.byteLength===bytes.buffer.byteLength;
  const keptBytes=keep?bytes:bytes.slice();
  const start=performance.now();
  counts[5]+=Math.round((start-t)*1000);
  const module=new WebAssembly.Module(colorHere(keptBytes,key));
  counts[6]+=Math.round((performance.now()-start)*1000);
  if(limit&&keptBytes.length<=limit){
    const entry={key,bytes:keptBytes,module};
    remember(key,entry);
    if(other)for(const peer of peers.values())offer(peer,entry);
  }
  if(duplicate||keptBytes.length>=6144)maybeRecord({key,bytes:keptBytes});
  lastEntry={key};
  return module;
}
export function moduleStats(cpus){
  if(!shared)return;
  const names=['attempts','bytes','sameWorkerEstimate','otherWorkerEstimate','hits','lookupUs','compileUs','shared','received','remoteHits','cloneFailures'];
  if(shared.phase)names.push('bootFeedback','touchFeedback');
  const rows=new Uint32Array(shared.buffer,0,stride*cpus);
  const out=Object.fromEntries(names.map((name,i)=>{
    let n=0;
    for(let id=0;id<cpus;id++)n+=Atomics.load(rows,id*stride+i);
    return [name,n];
  }));
  if(shared.asyncJit||shared.opfsJit){
    for(const [name,idx] of [['asyncQueued',13],['asyncInstalled',14],['prewarmed',15],['opfsDeliveries',15],['superBatches',16],['superMerged',17],['opfsHits',18],['clusterShared',19]]){
      let n=0;
      for(let id=0;id<cpus;id++)n+=Atomics.load(rows,id*stride+idx);
      out[name]=n;
    }
  }
  if(shared.jitLive){
    const live=new Int32Array(shared.jitLive,0,jitCounters.length);
    jitCounters.forEach((name,i)=>{const n=Atomics.load(live,i);out[name]=/[MN]s$/.test(name)?n/1000:n;});
  }
  return out;
}
