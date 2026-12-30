// SPDX-License-Identifier: AGPL-3.0-only
import {tuneKernel,stockBudget} from './jit-tuning.mjs';
import * as jitModules from './modules.mjs';
import {beginModules,shared as moduleState,moduleStats,notifyBootSettled,setDirectRamTarget,isTouchActive,isAnimActive} from './modules.mjs';
import {exitReason,queueStats} from './diagnostics.mjs';
import {check} from './validate.mjs';
import {Readbacks} from './readbacks.mjs';
import {astcDecoder} from './astc.mjs';
import {gpuAstcDecoder} from './astc-gpu.mjs';
import {collectPadding} from './rows.mjs';
import {waitForReply,traceTransfers} from './mailbox.mjs';
import {checkpoint} from './checkpoint.mjs';
import {checkGuestVm,selectHostProfile,selectOpfsBudgetMiB} from './host-scaling.mjs';
import {frameWriter,tracedPanel,traceMetal,traceMainJit} from './frame-trace.mjs';
import {observeScanout} from './scanout.mjs';
import {saveOpfsCheckpoint,loadOpfsCheckpoint,closeCheckpointPool} from './opfs-checkpoint.mjs';
import {loadOpfsOverlay,createOpfsOverlayTracker} from './opfs-overlay.mjs';
import {openOpfsShaderCache,hashBytes} from './opfs-shader-cache.mjs';
import {openOpfsPipelineCache} from './opfs-pipeline-cache.mjs';
import {openOpfsBootManifest} from './opfs-boot-manifest.mjs';
import {probeWebCodecsSupport} from './webcodecs-video.mjs';
import {prewarmYCbCr} from './ycbcr.mjs';
import {createWorkerSoundBridge} from './audio-bridge.mjs';
import {createInstaller} from './ipa.mjs';
import {fetchRoutes} from './vendor/js/core/net-fetch.ts';
import {networkSetup,publicRoutes} from './public-data.mjs';
import {relayNetwork} from './relay-net.mjs';
import ipaScript from './install-ipa.py';
import publicAdapter from './ipa-public.py';
import {block,readAhead,adaptiveReadAhead,parallelReads} from './disks.mjs';
import {createIoPool} from './io-pool.mjs';
import {calibrate} from './touch-clock.mjs';
import {connect} from './session.mjs';
import {createKernel} from './vendor/js/web.ts';
import {activityLog} from './activity.mjs';
import {cpuCounters} from './kw-counters.mjs';
import {profiledKernel,snapshot} from './profile.mjs';
import {LocalDisks} from '../Vetro/web/node/page-disk.mjs';
import {instantiate,Machine,DEV} from '../Vetro/web/node/vetro.mjs';
import {setupMetalDisk,runMetal,metalFlags,effectiveMetalFlags} from '../app/guest-metal.mjs';
import {setShaderCache,setPipelineCache} from '../app/metal-pipeline.mjs';

const reader=new FileReaderSync(), decode=new TextDecoder();
const read=f=>new Uint8Array(reader.readAsArrayBuffer(f));
const emit=(type,value)=>postMessage({type,value,time:performance.now()});
const fail=err=>emit('error',String(err)+' '+(err?.stack||''));
self.addEventListener('unhandledrejection',e=>fail(e.reason));
let text='', pending, write, systemLog=false, foundationMarks, activeGpu=null, pendingResize=null;
function output(bytes){
  const part=decode.decode(bytes,{stream:true});
  if (typeof LAB_RB_TRACE!=='undefined'&&LAB_RB_TRACE&&/RenderBox|precondition|iconservices|RBDevice|fatal|abort/i.test(part)){
    for(const line of part.split(/\r?\n/))if(/RenderBox|precondition|iconservices|RBDevice|fatal|abort/i.test(line))console.log('RBGPUREJ [VM] '+line.slice(0,220));
  }
  if (systemLog) emit('tty',part);
  text=(text+part).slice(-65536);
  // The unbuffered Foundation probe reports its milestones in order. These
  // are *console arrival* times. The console can batch multiple lines.
  if(foundationMarks){
    if(text.includes('3 dispatch_async: 7'))foundationMarks.async??=performance.now();
    if(text.includes('4 dispatch_after on main: fired'))foundationMarks.after??=performance.now();
    if(text.includes('5 NSTimer ticks: 3'))foundationMarks.timer??=performance.now();
  }
  const reason=exitReason(systemLog?text:part);
  if(reason)throw Error(reason);
  if(pending&&pending.re.test(text)){
    const p=pending; pending=null;
    p.resolve(text);
    text='';
  }
}
function until(re,cmd){
  return new Promise(resolve=>{
    if(pending)throw Error('Busy console');
    pending={resolve,re};
    if(cmd)write(cmd+'\n');
    if(text)output(new Uint8Array());
  });
}
// The optional JIT export fans out to the compiler shards. One unavailable
// cache must never prevent another from draining or fail a session save.
function flushOpfsCaches({notifyOpfsFlush},shaders,pipelines){
  try{notifyOpfsFlush?.()?.catch?.(()=>{});}catch{}
  for(const cache of [shaders,pipelines]){
    try{cache?.flush(Infinity);}catch{}
  }
}

// LAB_SNAPSHOT_ONECOPY: the kernel keeps the snapshot that it was started from for as long as it runs, and with it a
// second copy of the guest's RAM. It only ever asks later whether there was one, so the object itself stays. An idle
// checkpoint worker that unpacked this memory would hold on to it for another minute.
function releaseSnapshot(snapshot){
  if(typeof LAB_SNAPSHOT_ONECOPY==='undefined'||!LAB_SNAPSHOT_ONECOPY)return;
  snapshot.memory=snapshot.input=snapshot.gpu=null;
  closeCheckpointPool();
}

// A JSPI yield resumes the same Wasm stack. From v27 on, prefer the kernel's zero-EINTR
// bit-16 doorbell (TP_BELL_REENTER) so every task re-enters TurboFan user_mode_loop()
// on its next kernel exit; otherwise fall back to the pinned SDK's in-place park.
function armInstantReentry(current,enabled,idle,report,ringDoorbell){
  const canPark=typeof current.kernel?.holdForCommit==='function'&&typeof current.snapshot==='function';
  if(!enabled||(!ringDoorbell&&!canPark))return;
  const contacts=new Set();
  let finished=false,running,quietUntil=0;
  function attempt(){
    if(finished)return;
    if(contacts.size||performance.now()<quietUntil||!idle()){
      timer=setTimeout(attempt,500);
      return;
    }
    finished=true;
    const start=performance.now();
    running=(async()=>{
      if(ringDoorbell?.()){
        report('doorbell',performance.now()-start);
        return;
      }
      if(!canPark){report('skipped',performance.now()-start,'no park');return;}
      try{
        await current.snapshot({inPlace:true,dropCaches:false,commit(){},hold:()=>'continue'});
        report('resumed',performance.now()-start);
      }catch(err){
        // The SDK refuses a busy device or an unparkable task and runs on.
        report('skipped',performance.now()-start,err?.message);
      }
    })();
  }
  // V8 has no tier-up completion event. Give the background compiler a
  // head start and wait out any gesture, including a stationary finger.
  let timer=setTimeout(attempt,3000);
  return {
    input({phase,finger=-1,swipe,wheel,batch}){
      if(finished)return;
      if(phase===0||phase===1)contacts.add(finger);
      else if(phase>=2)contacts.delete(finger);
      if(phase!==undefined||swipe||wheel||batch)quietUntil=performance.now()+1500;
    },
    stop(){
      finished=true;
      clearTimeout(timer);
      return running;
    },
  };
}
function ikernelV31Args(alternate=false){
  if(alternate)return '';
  const v31=typeof LAB_IKERNEL_V31!=='undefined'&&Number(LAB_IKERNEL_V31)===1;
  const lean=typeof LAB_LEAN!=='undefined'?Number(LAB_LEAN):0;
  const jetsam=typeof LAB_JETSAM!=='undefined'&&Number(LAB_JETSAM)===1;
  if(!v31&&!lean&&!jetsam)return '';
  let flags='';
  if(lean===1)flags+=' --lean';
  else if(lean===2)flags+=' --lean=minimal';
  if(jetsam)flags+=' --jetsam';
  return flags;
}
async function start({files,backend,binaries,rounds,system,trace,alternate,publicData,offscreen,resumeSaved,persistData,benchTimeline,enforceFullVm,frameTrace,
  directPresentFast,instantReenter,metalTiming,batchFences,fastShadow,tfBeforeInstall,opfsJitProfile,overdrawCull,seedMigrate}){
  const liveTimeline=!!(LAB_TIMELINE&&benchTimeline!==false);
  const traceFrame=system&&frameTrace?frameWriter(frameTrace):null;
  const online=system&&backend==='unkernel'&&publicData===true;
  const [image,root,data]=files;
  if(!['unkernel','vetro'].includes(backend)||system&&backend!=='unkernel') throw Error('Unexpected backend');
  if(!Number.isInteger(rounds)||rounds<1||rounds>20) throw Error('Bad round count');
  for(const file of [root,data]){
    if(new DataView(read(file.slice(1080,1082)).buffer).getUint16(0,true)!==0xef53)throw Error('Missing ext4 metadata');
  }
  const stamp={rootSize:root.size,rootMtime:root.lastModified||0,dataSize:data.size,dataMtime:data.lastModified||0};
  const hostProfile=selectHostProfile(globalThis,{
    adaptive:typeof LAB_ADAPTIVE_HOST!=='undefined'&&LAB_ADAPTIVE_HOST,
    enforceFullVm:enforceFullVm===true||(typeof LAB_ENFORCE_FULL_VM!=='undefined'&&LAB_ENFORCE_FULL_VM),
    configuredCpus:LAB_CPUS,
    configuredMemoryMiB:LAB_SYSTEM_MIB,
    jitWorkers:typeof LAB_JIT_WORKERS!=='undefined'?LAB_JIT_WORKERS:0,
  });
  if(typeof LAB_IO_WORKERS!=='undefined'&&LAB_IO_WORKERS>0)
    hostProfile.ioWorkers=Math.min(hostProfile.ioWorkers,LAB_IO_WORKERS);
  const opfsCacheMiB=system&&LAB_IO_POOL&&typeof LAB_OPFS_CACHE!=='undefined'&&LAB_OPFS_CACHE
    ?await selectOpfsBudgetMiB(globalThis,hostProfile.ioWorkers,hostProfile.opfsQuotaFactor):0;
  systemLog=system||trace;
  const gpuLog=[];
  const io={reads:0,ms:0};
  const timed=file=>{
    const t=performance.now(),block=read(file);
    io.reads++;io.ms+=performance.now()-t;
    return block;
  };
  const diskCacheBlocks=system&&hostProfile.memoryMiB>=3840?2048:1024;
  const disks=new LocalDisks([null,root,data],LAB_TELEMETRY&&system?timed:read,diskCacheBlocks);
  const overlayEnabled=!!(system&&typeof LAB_OPFS_OVERLAY!=='undefined'&&LAB_OPFS_OVERLAY&&persistData===true);
  let overlayTracker=null,overlayLoadedPages=0;
  if(overlayEnabled&&!resumeSaved){
    try{
      const loadedOverlay=await loadOpfsOverlay({disks,stamp});
      if(loadedOverlay.loaded&&loadedOverlay.pages>0){
        overlayLoadedPages=loadedOverlay.pages;
        emit('tty',`[Overlay] Restored ${loadedOverlay.pages} persistent data pages (${Math.round(loadedOverlay.storedBytes/1024)} KiB LZ4) in ${loadedOverlay.ms} ms\n`);
      }
    }catch(err){
      emit('tty','[Overlay] Skipped corrupted saved data overlay: '+(err?.message||err)+'\n');
    }
  }
  if(overlayEnabled){
    overlayTracker=createOpfsOverlayTracker({
      disks,stamp,
      onFlush:info=>emit('overlay',{pages:info.pages,storedBytes:info.storedBytes,flushed:info.flushed,ms:info.ms}),
    });
  }
  if(system&&!LAB_IO_POOL){
    if(LAB_ADAPTIVE_IO)adaptiveReadAhead(disks,io);
    else if(LAB_READ_AHEAD)readAhead(disks,io);
  }
  const uk=backend==='unkernel',mem=system?hostProfile.memoryMiB:2048;
  let activeCpus=system?hostProfile.cpus:1,activeMemMiB=mem,activeOnline=online,guestVm;
  let live=false;
  const videoCapsPromise=system&&typeof LAB_WEBCODECS_VIDEO!=='undefined'&&LAB_WEBCODECS_VIDEO
    ?probeWebCodecsSupport().catch(()=>null):Promise.resolve(null);
  let gpuDoneLogs=0;
  const gpu=await setupMetalDisk(disks,binaries.kit,binaries.record,binaries.compiler,s=>{
    if(!live)gpuLog.push(s);
    if(typeof LAB_RB_TRACE!=='undefined'&&LAB_RB_TRACE&&/reject|fail|error|unsupported|invalid|renderbox|precondition|552|554|192x192/i.test(s))console.log('RBGPUREJ '+s);
    if(systemLog){
      if(live&&!liveTimeline&&s.startsWith('WebGPU completed ')&&++gpuDoneLogs>20)return;
      emit('gpu',s);
    }
  });
  const directPresent=Number(directPresentFast??(typeof LAB_DIRECT_PRESENT_FAST!=='undefined'&&LAB_DIRECT_PRESENT_FAST))===1;
  const reenter=Number(instantReenter??(typeof LAB_INSTANT_REENTER!=='undefined'&&LAB_INSTANT_REENTER))===1;
  gpu.batchFences=Number(batchFences??(typeof LAB_METAL_BATCH_FENCES!=='undefined'&&LAB_METAL_BATCH_FENCES))===1;
  gpu.link.fastShadow=Number(fastShadow??(typeof LAB_METAL_FAST_SHADOW!=='undefined'&&LAB_METAL_FAST_SHADOW))===1;
  gpu.overdrawCull=Number(overdrawCull??(typeof LAB_METAL_OVERDRAW_CULL!=='undefined'&&LAB_METAL_OVERDRAW_CULL))===1;
  if(system&&Number(metalTiming??(typeof LAB_METAL_TIMING!=='undefined'&&LAB_METAL_TIMING))===1)gpu.metalTiming={};
  if(uk&&typeof LAB_DIRECT_RAM!=='undefined'&&LAB_DIRECT_RAM){
    gpu.link.enableDirectRam(true);
    setDirectRamTarget(gpu.link);
  }
  let shaderCache=null,pipelineCache=null,bootManifest=null,zramActive=false,bootBlobPreloaded=0;
  if(system){
    gpu.astcDecoder=astcDecoder(binaries.astc);
    gpu.gpuAstcDecoder=gpuAstcDecoder(gpu.gpu);
    prewarmYCbCr(gpu.gpu,gpu);
    const [vcaps,sCache,pCache,bRes]=await Promise.all([
      videoCapsPromise,
      typeof LAB_OPFS_SHADERS!=='undefined'&&LAB_OPFS_SHADERS
        ?openOpfsShaderCache({compilerBytes:binaries.compiler}).catch(()=>null):Promise.resolve(null),
      typeof LAB_OPFS_PIPELINES!=='undefined'&&LAB_OPFS_PIPELINES
        ?openOpfsPipelineCache({gpu:gpu.gpu,compilerBytes:binaries.compiler}).catch(()=>null):Promise.resolve(null),
      LAB_IO_POOL&&typeof LAB_BOOT_MANIFEST!=='undefined'&&LAB_BOOT_MANIFEST&&!resumeSaved
        ?openOpfsBootManifest({stamp}).then(async m=>{
          if(!m)return null;
          const pre=await m.preloadBlocks(disks).catch(()=>null);
          return {m,pre};
        }).catch(()=>null):Promise.resolve(null),
    ]);
    if(vcaps?.supported){
      vcaps.p010=!!(vcaps.hevc10&&gpu.gpu?.features?.has?.('texture-formats-tier1'));
      gpu.enableVideoCaps(vcaps);
    }
    shaderCache=sCache;
    if(shaderCache)setShaderCache(gpu.compiler,shaderCache);
    pipelineCache=pCache;
    if(pipelineCache)setPipelineCache(gpu.gpu,pipelineCache);
    bootManifest=bRes?.m||null;
    if(bRes?.pre?.loaded>0){
      bootBlobPreloaded=bRes.pre.loaded;
      emit('tty',`[BootCache] Preloaded ${bRes.pre.loaded} rootfs boot blocks (${Math.round((bRes.pre.bytes||0)/1024)} KiB LZ4) in ${bRes.pre.ms} ms\n`);
    }
  }
  if(system&&LAB_ROWS)gpu.collectPadding=collectPadding;
  if(system&&LAB_GPU_RESIDENT){
    gpu.gpuResident=true;
    gpu.onAsyncError=err=>fail(err);
    if(offscreen){
      gpu.offscreen=offscreen;
      gpu.pendingResize=pendingResize;
    }
  }
  activeGpu=gpu;
  if(uk&&LAB_BATCH)gpu.submitBatch=true;
  const asyncJit=system&&typeof LAB_ASYNC_JIT!=='undefined'&&LAB_ASYNC_JIT;
  const opfsJit=system&&typeof LAB_OPFS_JIT!=='undefined'&&LAB_OPFS_JIT;
  if((LAB_TELEMETRY||LAB_MODULE_KIB||asyncJit||opfsJit)&&system){
    const begin=traceFrame&&asyncJit?(...args)=>traceMainJit(beginModules,args,()=>moduleState,frameTrace,traceFrame):beginModules;
    begin(LAB_MODULE_KIB*1024,LAB_SHARE,LAB_WORDS,LAB_PHASE,{
      asyncJit,
      superMerge:typeof LAB_SUPER_MERGE!=='undefined'?LAB_SUPER_MERGE:true,
      proactiveCluster:typeof LAB_PROACTIVE_CLUSTER!=='undefined'?LAB_PROACTIVE_CLUSTER:true,
      asyncMinBytes:typeof LAB_ASYNC_JIT_MIN!=='undefined'?LAB_ASYNC_JIT_MIN:2048,
      asyncTouchMinBytes:typeof LAB_ASYNC_JIT_TOUCH_MIN!=='undefined'?LAB_ASYNC_JIT_TOUCH_MIN:0,
      jitWorkers:hostProfile.jitWorkers,
      opfsJit,
      opfsJitProfile:Number(opfsJitProfile??(typeof LAB_OPFS_JIT_PROFILE!=='undefined'&&LAB_OPFS_JIT_PROFILE))===1,
      seedMigrate:seedMigrate!==undefined?Number(seedMigrate)!==0:(typeof LAB_JIT_SEED_MIGRATE==='undefined'||Number(LAB_JIT_SEED_MIGRATE)!==0),
      tfBeforeInstall:Number(tfBeforeInstall??(typeof LAB_TF_BEFORE_INSTALL!=='undefined'&&LAB_TF_BEFORE_INSTALL))===1,
      tfInstallCapMs:typeof LAB_TF_INSTALL_CAP_MS!=='undefined'?LAB_TF_INSTALL_CAP_MS:undefined,
      tfFreshCapMs:typeof LAB_TF_FRESH_CAP_MS!=='undefined'?LAB_TF_FRESH_CAP_MS:undefined,
      tfActiveTierup:typeof LAB_TF_ACTIVE_TIERUP!=='undefined'&&LAB_TF_ACTIVE_TIERUP,
      tfActiveBudgetMs:typeof LAB_TF_ACTIVE_BUDGET_MS!=='undefined'?LAB_TF_ACTIVE_BUDGET_MS:undefined,
      tfActivePaceMs:typeof LAB_TF_ACTIVE_PACE_MS!=='undefined'?LAB_TF_ACTIVE_PACE_MS:undefined,
      tfUiWait:typeof LAB_TF_UI_WAIT!=='undefined'&&LAB_TF_UI_WAIT,
      tfUiCapMs:typeof LAB_TF_UI_CAP_MS!=='undefined'?LAB_TF_UI_CAP_MS:undefined,
      tfUiCalls:typeof LAB_TF_UI_CALLS!=='undefined'?LAB_TF_UI_CALLS:undefined,
      tfUiSliceMs:typeof LAB_TF_UI_SLICE_MS!=='undefined'?LAB_TF_UI_SLICE_MS:undefined,
      moduleColoring:typeof LAB_MODULE_COLORING!=='undefined'&&LAB_MODULE_COLORING,
      moduleColorMod:typeof LAB_MODULE_COLOR_MOD!=='undefined'?LAB_MODULE_COLOR_MOD:undefined,
      moduleColorUiOnly:typeof LAB_MODULE_COLOR_UI_ONLY!=='undefined'&&LAB_MODULE_COLOR_UI_ONLY,
      moduleColorMaxMerge:typeof LAB_MODULE_COLOR_MAX_MERGE!=='undefined'?LAB_MODULE_COLOR_MAX_MERGE:undefined,
      bgBootSkipCompile:typeof LAB_BG_BOOT_SKIP_COMPILE!=='undefined'&&LAB_BG_BOOT_SKIP_COMPILE,
      fgPrio:typeof LAB_JIT_FG_PRIO!=='undefined'&&LAB_JIT_FG_PRIO,
      opfsFgDefer:typeof LAB_OPFS_FG_DEFER!=='undefined'&&LAB_OPFS_FG_DEFER,
      engineDigest:opfsJit&&binaries.kernel?hashBytes(binaries.kernel):'',
      jitBootThreshold:typeof LAB_JIT_BOOT_THRESH!=='undefined'?LAB_JIT_BOOT_THRESH:0,
      jitUiThreshold:typeof LAB_JIT_UI_THRESH!=='undefined'?LAB_JIT_UI_THRESH:0,
      jitIdleThreshold:typeof LAB_JIT_IDLE_THRESH!=='undefined'?LAB_JIT_IDLE_THRESH:0,
      jitUiAtPanel:typeof LAB_JIT_UI_AT_PANEL!=='undefined'&&LAB_JIT_UI_AT_PANEL,
      jitWake:typeof LAB_JIT_WAKE!=='undefined'&&LAB_JIT_WAKE,
      eventYield:typeof LAB_EVENT_YIELD!=='undefined'&&LAB_EVENT_YIELD,
      offvcpuEmit:typeof LAB_OFFVCPU_EMIT!=='undefined'&&LAB_OFFVCPU_EMIT,
      pageHeatThresh:typeof LAB_PAGE_HEAT_THRESH!=='undefined'?LAB_PAGE_HEAT_THRESH:0,
      touchYieldUs:typeof LAB_TOUCH_YIELD_US!=='undefined'?LAB_TOUCH_YIELD_US:6000,
      animYieldUs:typeof LAB_ANIM_YIELD_US!=='undefined'?LAB_ANIM_YIELD_US:0,
      cpu0TouchYieldUs:typeof LAB_CPU0_YIELD_US!=='undefined'?LAB_CPU0_YIELD_US:1000,
      cpu0IdleYieldUs:typeof LAB_CPU0_IDLE_YIELD_US!=='undefined'?LAB_CPU0_IDLE_YIELD_US:4000,
      bgTouchYieldUs:typeof LAB_BG_YIELD_US!=='undefined'?LAB_BG_YIELD_US:20000,
      offThreadWarm:typeof LAB_OFFTHREAD_WARM!=='undefined'?LAB_OFFTHREAD_WARM:true,
      bootSuperWaitMs:typeof LAB_BOOT_SUPER_MS!=='undefined'?LAB_BOOT_SUPER_MS:2,
      postSuperWaitMs:typeof LAB_POST_SUPER_MS!=='undefined'?LAB_POST_SUPER_MS:0,
      maxConcurrentHiPost:typeof LAB_POST_HI_CONC!=='undefined'?LAB_POST_HI_CONC:8,
      loTouchPause:typeof LAB_LO_TOUCH_PAUSE!=='undefined'&&LAB_LO_TOUCH_PAUSE,
      superBackpressure:typeof LAB_SUPER_BACKPRESSURE!=='undefined'&&LAB_SUPER_BACKPRESSURE,
      live:typeof LAB_LIVE_SUPERPACK!=='undefined'?{
        pack:LAB_LIVE_SUPERPACK,packN:LAB_LIVE_SUPERPACK_N,stableMs:LAB_LIVE_SUPERPACK_STABLE_MS,
        postBootGraceMs:typeof LAB_LIVE_PACK_GRACE_MS!=='undefined'?LAB_LIVE_PACK_GRACE_MS:0,
        quietMs:typeof LAB_LIVE_PACK_QUIET_MS!=='undefined'?LAB_LIVE_PACK_QUIET_MS:0,
        packPaceMs:typeof LAB_LIVE_PACK_PACE_MS!=='undefined'?LAB_LIVE_PACK_PACE_MS:0,
        packPostBootOnly:typeof LAB_LIVE_PACK_POSTBOOT_ONLY!=='undefined'&&LAB_LIVE_PACK_POSTBOOT_ONLY,
        pretier:LAB_TURBOFAN_PRETIER,calls:LAB_TURBOFAN_CALLS,budgetMs:LAB_TURBOFAN_BUDGET_MS,
        tierPaceMs:typeof LAB_TURBOFAN_PACE_MS!=='undefined'?LAB_TURBOFAN_PACE_MS:0,
        dedup:LAB_JIT_DEDUP,
      }:null,
    });
  }
  let bootSettledNotified=false,bootManifestSaved=false,bootBlocksSaved=false,bootBlocksInFlight=false,idleQuietTicks=0,lastSeqSeen=0,lastTickAt=performance.now(),recentFps=60;
  const maybeSettleCaches=()=>{
    if(!live)return;
    const seq=gpu.display?.sequence??0;
    const now=performance.now();
    const dt=Math.max(100,now-lastTickAt);
    recentFps=((seq-lastSeqSeen)*1000)/dt;
    lastSeqSeen=seq;lastTickAt=now;
    // Never write or fsync OPFS caches during active touch/drag or >15 fps motion.
    // Note: iOS 26's Home Screen Clock icon second hand animates at ~10 fps, so
    // untouched Home Screen idle stays <= 15 fps while drags/Stopwatch run at 30-60 fps.
    if((push&&!push.idle())||isTouchActive()||recentFps>15){idleQuietTicks=0;return;}
    if(seq>0&&(gpu.liveGlass||seq>=20)){
      if(!bootSettledNotified){
        bootSettledNotified=true;
        notifyBootSettled();
      }
      idleQuietTicks++;
      // Flush boot manifest and shader/pipeline OPFS caches while untouched & <= 15 fps.
      if(!bootManifestSaved&&bootManifest){
        bootManifestSaved=true;
        void bootManifest.save();
      }
      shaderCache?.flush(32);
      pipelineCache?.flush(32);
      // Start off-thread LZ4 boot-block OPFS snapshot after 6+ seconds of
      // sustained untouched low-fps idle (idleQuietTicks >= 3) so short pauses
      // between drags never trigger background SSD/APFS flush contention.
      if(!bootBlocksSaved&&!bootBlocksInFlight&&seq>=15&&bootManifest&&idleQuietTicks>=3){
        bootBlocksInFlight=true;
        void bootManifest.saveBlocks(disks,()=>{
          if(phase!=='running')return 'abort';
          if(push&&!push.idle())return true;
          if(isTouchActive()||isAnimActive())return true;
          return recentFps>15;
        }).then(ok=>{
          bootBlocksInFlight=false;
          if(ok)bootBlocksSaved=true;
        },()=>{bootBlocksInFlight=false;});
      }
    }
  };
  gpu.onLiveGlass=()=>{
    if(!live)return;
    if(!bootSettledNotified){
      bootSettledNotified=true;
      notifyBootSettled();
    }
  };
  let overlayFlushTick=0;
  if(overlayTracker){
    setInterval(()=>{
      // Never block the GPU/CPU0 worker thread with synchronous LZ4 + OPFS fsync
      // while the display is actively animating (> 3 fps) or during touch input!
      if(phase!=='running'||(gpu.display?.sequence??0)<5||(push&&!push.idle())||isTouchActive()||recentFps>3||isAnimActive())return;
      overlayFlushTick++;
      // Wait for SpringBoard boot burst to settle before periodic background appends.
      if(overlayFlushTick>=2)void overlayTracker.flush(false,128);
    },20000);
  }
  if((LAB_TELEMETRY||traceFrame)&&system){
    gpu.profile={receivedBytes:0,sentBytes:0,reusedBytes:0,runMs:0,commandMs:0,submissions:0,encodeMs:0,uploadMs:0,waitMs:0,writebackMs:0};
    if(gpu.metalTiming)gpu.profile.metalTiming=gpu.metalTiming;
    if(traceFrame)traceMetal(gpu,traceFrame);
  }
  if(gpu.metalTiming&&!LAB_TELEMETRY){
    setInterval(()=>console.log('LABMETAL '+JSON.stringify(gpu.metalTiming)),2000);
  }
  if(LAB_TELEMETRY&&system){
    if(liveTimeline)traceTransfers(gpu.link);
    gpu.profile.astc=gpu.gpu.features.has('texture-compression-astc');
    const t=performance.now();
    setInterval(()=>{
      maybeSettleCaches();
      console.log('LABMETRICS '+JSON.stringify({ms:performance.now()-t,vm:guestVm,io,jit:moduleStats(activeCpus),
        gpu:gpu.profile,frames:gpu.display?.sequence,relay:queueStats(gpu),input:gpu.inputStats,
        ...(gpu.link.directEnabled?{direct:gpu.link.directStats}:{}),
        ...(bootManifest?{manifest:bootManifest.stats()}:{}),
        ...(shaderCache?{shaders:shaderCache.stats()}:{}),
        ...(pipelineCache?{pipelines:pipelineCache.stats()}:{}),
        ...(overlayTracker?{overlay:{...overlayTracker.stats(),loadedPages:overlayLoadedPages}}:{})}));
    },2000);
  }else if(shaderCache||pipelineCache||opfsJit||bootManifest||overlayTracker){
    setInterval(maybeSettleCaches,2000);
  }
  if(system&&LAB_POOL)gpu.readbacks=new Readbacks(gpu.profile);
  gpu.gpu.lost.then(info=>fail('WebGPU lost: '+info.message));
  gpu.gpu.addEventListener('uncapturederror',event=>fail(event.error));
  // Three private 4 MiB slots after the Metal mailbox. Never enable swap
  // on this scratch device. The guest root is read-only on both backends.
  function stage(mib,name,asset){
    if(!asset?.length||asset.length>4<<20) throw Error('Invalid '+name);
    disks.transfer(0,mib<<20,asset,true);
    return 'dd if=/dev/vdc of=/tmp/'+name+' bs=65536 skip='+mib*16+' count='+Math.ceil(asset.length/65536)+' && chmod 755 /tmp/'+name;
  }
  const install=stage(20,'ikernel',binaries.ikernel);
  const probe=stage(24,'p0',binaries.probe);
  const extra=system?stage(28,'kwbox',binaries.kwbox):stage(28,'foundation',binaries.foundation);
  const linux=uk?null:read(image);
  let touchClock=null;
  let vm,open,phase='running',saved,push,reentry;
  function verifyVm(restored=false){
    const cpus=vm.stats().cpus,ramMiB=vm.memoryMiB;
    const {requestedCpus,requestedRamMiB,hostCores,adaptive}=hostProfile;
    const ioWorkers=LAB_IO_POOL?hostProfile.ioWorkers:0,jitWorkers=moduleState?.jitWorkers??0;
    guestVm={cpus,ramMiB,requestedCpus,requestedRamMiB,hostCores,adaptive,ioWorkers,jitWorkers,restored,reenterPath:'none',reenterMs:0};
    if(system)emit('vm',guestVm);
    checkGuestVm(guestVm,system&&!adaptive);
    const fallback=system&&!restored&&hostProfile.memoryFallbackMiB.includes(ramMiB);
    if(cpus!==activeCpus||(ramMiB!==activeMemMiB&&!fallback))
      throw Error(`VM requested ${activeCpus} vCPUs / ${activeMemMiB} MiB, got ${cpus} vCPUs / ${ramMiB} MiB`);
    activeMemMiB=ramMiB;
    if(system)emit('tty',`[Host] ${cpus} vCPUs (${hostCores} host cores), ${ramMiB} MiB RAM, requested ${requestedCpus} vCPUs / ${requestedRamMiB} MiB, ${ioWorkers} I/O workers, ${jitWorkers} JIT workers${opfsCacheMiB?`, ${opfsCacheMiB*ioWorkers} MiB OPFS disk cache`:''}\n`);
  }
  // Only the original website's opt-in compatibility mode includes the
  // bundle adapter. The private relay always uses the plain installer.
  const adapt=online&&!LAB_RELAY;
  const script=LAB_RELAY||!online?ipaScript:publicAdapter+'\n'+ipaScript;
  const installer=system?createInstaller(script,value=>emit('ipa',value),adapt):null;
  function watch(current){
    current.exited.then(res=>{
      if(current===vm&&!(phase==='saving'&&res.kind==='stopped'))fail('Kernel exited '+JSON.stringify(res));
    });
  }
  function attach(current,instant=false){
    connect(traceFrame?tracedPanel(current,traceFrame):current,gpu,emit,input=>{
      gpu.display.directPresentFast=directPresent;
      gpu.display.metalTiming=gpu.metalTiming;
      if(traceFrame&&!gpu.profile.scanout)gpu.profile.scanout=observeScanout(gpu.display,traceFrame);
      push=input;
      phase='running';
      if(instant){
        // Every kernel since v27 answers the re-entry bell (TP_BELL_REENTER in kw-v27-linux.py).
        const bell=typeof LAB_ENGINE==='string'&&Number(/^v(\d+)/.exec(LAB_ENGINE)?.[1])>=27&&typeof jitModules.ringInstantReenter==='function'
          ?()=>jitModules.ringInstantReenter():null;
        reentry=armInstantReentry(current,reenter,()=>{
          const activity=moduleState?.touchActive;
          return vm===current&&phase==='running'&&push.idle()&&!isTouchActive()&&
            !(activity?.length>1&&Atomics.load(activity,1))&&!installer.busy&&!bridgeBusy&&
            !gpu.link.active&&!gpu.link.answer&&!gpu.displayWaits.size;
        },(result,ms,reason)=>{
          reentry=null;
          Object.assign(guestVm,{reenterPath:{doorbell:'doorbell',resumed:'park'}[result]??'none',reenterMs:ms});
          emit('vm',guestVm);
          emit('tty','[Instant Boot] Re-entry '+result+' in '+ms.toFixed(1)+' ms'+(reason?' ('+reason+')':'')+'\n');
        },bell);
      }
    },touchClock).catch(err=>{
      if(current===vm&&phase!=='saving'&&phase!=='saved')fail(err);
    });
  }
  let bridgeBusy=false;
  let helperQueue=Promise.resolve();
  const MIC_RING_CAP=256*1024;
  let micRing=new Uint8Array(0);
  let lastMedia={micFrames:0,camFrames:0,lastCamWrite:0,lastMicWrite:0};
  let hudEnabled=false,hudTimer=0,hudLastFrames=0,hudLastAt=0;
  function emitHud(){
    if(!vm||phase!=='running')return;
    const now=performance.now();
    const seq=gpu.display?.sequence??0;
    const dt=hudLastAt?Math.max(0.001,(now-hudLastAt)/1000):0;
    const fps=dt>0&&seq>=hudLastFrames?Math.round(((seq-hudLastFrames)/dt)*10)/10:0;
    hudLastFrames=seq;hudLastAt=now;
    const vstats=vm.stats();
    const mstats=moduleStats(activeCpus);
    const prof=gpu.profile??{};
    const dstats=gpu.link?.directStats??{};
    const dTotal=(dstats.zeroCopyHits||0)+(dstats.pooledHits||0)+(dstats.fallbacks||0);
    const zcPct=dTotal?Math.round(((dstats.zeroCopyHits||0)/dTotal)*100):0;
    const ostats=overlayTracker?.stats?.()??null;
    const sstats=shaderCache?.stats?.()??null;
    const pstats=pipelineCache?.stats?.()??null;
    const avgFrameMs=prof.submissions?Math.round((prof.commandMs/prof.submissions)*10)/10:0;
    const avgUploadMs=prof.submissions?Math.round((prof.uploadMs/prof.submissions)*10)/10:0;
    emit('hud',{
      fps,frames:seq,cpus:vstats.cpus,memMiB:activeMemMiB,
      avgFrameMs,avgUploadMs,submissions:prof.submissions||0,
      gpuResident:!!gpu.gpuResident,offscreen:!!gpu.display?.offscreen,
      jitCompiled:vstats.jit?.compiled||0,jitLive:vstats.jit?.live||0,
      jitCompileMs:Math.round((mstats.compileUs||0)/1000),jitPrewarmed:mstats.prewarmed||0,
      directZeroCopyPct:zcPct,directReadMiB:Math.round(((dstats.readBytes||0)/1048576)*10)/10,
      directEvictions:dstats.evictions||0,
      overlayPages:ostats?.pages||0,overlayDeduped:ostats?.totalDedupedPages||0,
      overlayMiB:Math.round(((ostats?.logBytes||0)/1048576)*10)/10,
      shaderHits:sstats?.hits||0,shaderReq:(sstats?.hits||0)+(sstats?.misses||0),
      pipeHits:pstats?.hits||0,pipeReq:(pstats?.hits||0)+(pstats?.misses||0),
      gpuFeatures:(gpu.gpuLimits?.features||[]).length,
      maxStorageBufs:gpu.gpuLimits?.maxStorageBuffersPerShaderStage||8,
      deviceLost:gpu.deviceLost?.reason||'',
      zramActive:zramActive||/\[VM\] zram \d+ MiB LZ4 swap active/.test(text),
      bootBlobPreloaded,
    });
  }
  function setHudEnabled(on){
    hudEnabled=!!on;
    if(hudTimer){clearInterval(hudTimer);hudTimer=0;}
    if(hudEnabled){
      hudLastFrames=gpu.display?.sequence??0;
      hudLastAt=performance.now();
      emitHud();
      hudTimer=setInterval(emitHud,1500);
    }
  }
  function runGuestHelper(pyCode,args,stdinBytes){
    const job=async()=>{
      if(!vm||phase!=='running')throw Error('Guest not running');
      const proc=await vm.spawn('/usr/bin/python3',['-I','-S','-u','-c',pyCode,...args],{pty:false,user:'root',cwd:'/',timeout:16000});
      try{
        const writer=proc.stdin.getWriter();
        const writeJob=(async()=>{
          try{
            if(stdinBytes&&stdinBytes.byteLength){
              for(let off=0;off<stdinBytes.byteLength;off+=65536){
                await writer.write(stdinBytes.subarray(off,Math.min(stdinBytes.byteLength,off+65536)));
              }
            }
            await writer.close();
          }finally{writer.releaseLock();}
        })();
        let outText='';
        const readJob=(async()=>{
          for await(const chunk of proc.stdout.pipeThrough(new TextDecoderStream())){
            outText=(outText+chunk).slice(-4096);
          }
        })();
        const [exit]=await Promise.all([proc.ended,writeJob,readJob,proc.stderr.cancel()]);
        if(exit.type!=='exit'||exit.code!==0)throw Error(outText.trim()||'Helper exited '+exit.code);
        return outText.trim();
      }finally{
        await proc.close().catch(()=>{});
      }
    };
    const next=helperQueue.then(job,job);
    helperQueue=next.catch(()=>{});
    return next;
  }
  async function control({data}){
    if(data.type==='resize'){
      pendingResize=data;
      if(gpu.display?.offscreen)gpu.display.resizeOffscreen(data.width,data.height);
      else gpu.pendingResize=data;
      return;
    }
    if(data.type!=='input')return;
    if(data.flushOpfs){
      flushOpfsCaches(jitModules,shaderCache,pipelineCache);
      return;
    }
    if(!push&&phase==='running')return;
    if(data.hud!==undefined){
      setHudEnabled(data.hud);
      return;
    }
    if(data.flushOverlay){
      try{
        const res=overlayTracker
          ?await overlayTracker.flush(false,Infinity,{compactRatio:1.5,minCompactBytes:4*1024*1024})
          :{flushed:0,deduped:0,pages:disks.layers[2].size,storedBytes:0};
        emit('overlay-flushed',res);
      }catch{
        emit('overlay-flushed',{flushed:0,deduped:0,pages:0,storedBytes:0});
      }
      return;
    }
    if(data.ipa&&installer){
      await installer.request(phase==='running'&&push?vm:null,data.ipa);
      if(overlayTracker)void overlayTracker.flush();
      return;
    }
    if(data.location){
      const {lat,lon,name=''}=data.location;
      const py=`import sys,os,json,plistlib,signal
lat,lon,label=float(sys.argv[1]),float(sys.argv[2]),sys.argv[3]
mobile='/data/root/private/var/mobile' if os.path.isdir('/data/root/private/var/mobile') else '/var/mobile'
prefs=os.path.join(mobile,'Library/Preferences')
os.makedirs(prefs,exist_ok=True)
with open(os.path.join(prefs,'com.tabphone.location.json'),'w') as f:
 json.dump({'lat':lat,'lon':lon,'name':label},f)
with open('/tmp/tabphone-gps.gpx','w') as f:
 f.write(f'<?xml version="1.0"?><gpx version="1.1"><wpt lat="{lat}" lon="{lon}"><name>{label}</name></wpt></gpx>\\n')
p=os.path.join(prefs,'com.apple.locationd.plist')
d={}
try:
 with open(p,'rb') as f: d=plistlib.load(f)
except Exception: pass
d['SimulatedLatitude']=lat; d['SimulatedLongitude']=lon; d['SimulationEnabled']=True
tmp=p+'.tmp'
with open(tmp,'wb') as f: plistlib.dump(d,f)
os.replace(tmp,p)
sig=0
for ent in os.listdir('/proc'):
 if not ent.isdigit(): continue
 try:
  with open('/proc/'+ent+'/comm') as f: c=f.read().strip()
  if c=='locationd':
   os.kill(int(ent),signal.SIGHUP); sig+=1
 except Exception: pass
print(f'{lat:.4f},{lon:.4f}'+(f' (refreshed)' if sig else ''))`;
      runGuestHelper(py,[String(lat),String(lon),String(name).slice(0,64)],null)
        .then(r=>{emit('bridge',{kind:'gps',ok:true,detail:name?`${name} (${r})`:r});void overlayTracker?.flush();})
        .catch(err=>emit('bridge',{kind:'gps',ok:false,detail:err?.message||'GPS update failed'}));
      return;
    }
    if(data.readClipboard){
      const py=`import os,sys
mobile='/data/root/private/var/mobile' if os.path.isdir('/data/root/private/var/mobile') else '/var/mobile'
cands=[]
pb=os.path.join(mobile,'Library/Caches/com.apple.Pasteboard')
if os.path.isdir(pb):
 for root,_,files in os.walk(pb):
  for fn in files:
   if fn=='tabphone-clipboard.txt' or 'utf8-plain-text' in fn or 'plain-text' in fn:
    fp=os.path.join(root,fn)
    try:
     st=os.stat(fp)
     if 0<st.st_size<=65536: cands.append((st.st_mtime,fp))
    except Exception: pass
for fp in ('/tmp/tabphone-clipboard.txt',):
 try:
  st=os.stat(fp)
  if 0<st.st_size<=65536: cands.append((st.st_mtime,fp))
 except Exception: pass
cands.sort(reverse=True)
if not cands:
 sys.stdout.write('')
else:
 with open(cands[0][1],'rb') as f: raw=f.read(65536)
 sys.stdout.write(raw.decode('utf-8',errors='replace'))`;
      runGuestHelper(py,[],null)
        .then(text=>emit('bridge',{kind:'clipboard-read',ok:true,text,detail:text?`Read ${text.length} chars from guest`:'Guest clipboard is empty'}))
        .catch(err=>emit('bridge',{kind:'clipboard-read',ok:false,text:'',detail:err?.message||'Clipboard read failed'}));
      return;
    }
    if(data.clipboard!==undefined){
      const bytes=new TextEncoder().encode(String(data.clipboard).slice(0,65536));
      const py=`import sys,os
data=sys.stdin.buffer.read()
mobile='/data/root/private/var/mobile' if os.path.isdir('/data/root/private/var/mobile') else '/var/mobile'
for p in (os.path.join(mobile,'Library/Caches/com.apple.Pasteboard/tabphone-clipboard.txt'),'/tmp/tabphone-clipboard.txt'):
 os.makedirs(os.path.dirname(p),exist_ok=True)
 with open(p,'wb') as f: f.write(data)
print(len(data))`;
      runGuestHelper(py,[],bytes)
        .then(n=>emit('bridge',{kind:'clipboard',ok:true,detail:`Synced ${n} UTF-8 bytes to guest`}))
        .catch(err=>emit('bridge',{kind:'clipboard',ok:false,detail:err?.message||'Clipboard sync failed'}));
      return;
    }
    if(data.importFile){
      if(bridgeBusy){emit('bridge',{kind:'import',ok:false,detail:'Import already in progress'});return;}
      bridgeBusy=true;
      const {safeName,kind,file}=data.importFile;
      (async()=>{
        try{
          const bytes=new Uint8Array(await file.arrayBuffer());
          const py=`import sys,os
name,kind=sys.argv[1],sys.argv[2]
data=sys.stdin.buffer.read()
mobile='/data/root/private/var/mobile' if os.path.isdir('/data/root/private/var/mobile') else '/var/mobile'
dl=os.path.join(mobile,'Media/Downloads')
os.makedirs(dl,exist_ok=True)
dst=os.path.join(dl,name)
with open(dst,'wb') as f: f.write(data)
if kind=='photo':
 dcim=os.path.join(mobile,'Media/DCIM/100APPLE')
 os.makedirs(dcim,exist_ok=True)
 with open(os.path.join(dcim,name),'wb') as f: f.write(data)
print('/var/mobile/Media/Downloads/'+name)`;
          const dst=await runGuestHelper(py,[safeName,kind],bytes);
          emit('bridge',{kind:'import',ok:true,detail:`Imported ${safeName} (${Math.max(1,Math.round(bytes.byteLength/1024))} KiB) -> ${dst}`});
          void overlayTracker?.flush();
        }catch(err){
          emit('bridge',{kind:'import',ok:false,detail:err?.message||'File import failed'});
        }finally{bridgeBusy=false;}
      })();
      return;
    }
    if(data.media==='mic'||data.media==='camera'){
      if(data.media==='mic'){
        lastMedia.micFrames++;
        if(data.pcm?.byteLength&&phase==='running'&&vm){
          const chunk=data.pcm instanceof Uint8Array?data.pcm:new Uint8Array(data.pcm);
          const merged=new Uint8Array(Math.min(MIC_RING_CAP,micRing.byteLength+chunk.byteLength));
          const keep=merged.byteLength-chunk.byteLength;
          if(keep>0)merged.set(micRing.subarray(micRing.byteLength-keep),0);
          merged.set(chunk.subarray(Math.max(0,chunk.byteLength-merged.byteLength)),Math.max(0,keep));
          micRing=merged;
          if(performance.now()-lastMedia.lastMicWrite>1000&&!bridgeBusy){
            lastMedia.lastMicWrite=performance.now();
            const snap=micRing.slice();
            const py=`import sys,os
raw=sys.stdin.buffer.read()
for p in ('/tmp/tabphone-mic.pcm','/data/root/private/var/mobile/tmp/tabphone-mic.pcm'):
 d=os.path.dirname(p)
 if os.path.isdir(os.path.dirname(d)) or d=='/tmp':
  os.makedirs(d,exist_ok=True)
  tmp=p+'.tmp'
  with open(tmp,'wb') as f: f.write(raw)
  os.replace(tmp,p)
print(len(raw))`;
            void runGuestHelper(py,[],snap).catch(()=>{});
          }
        }
      }else if(data.jpeg&&performance.now()-lastMedia.lastCamWrite>2000&&!bridgeBusy&&phase==='running'&&vm){
        lastMedia.camFrames++;
        lastMedia.lastCamWrite=performance.now();
        const py=`import sys,os
raw=sys.stdin.buffer.read()
for p in ('/tmp/tabphone-camera.jpg','/data/root/private/var/mobile/tmp/tabphone-camera.jpg'):
 d=os.path.dirname(p)
 if os.path.isdir(os.path.dirname(d)) or d=='/tmp':
  os.makedirs(d,exist_ok=True)
  tmp=p+'.tmp'
  with open(tmp,'wb') as f: f.write(raw)
  os.replace(tmp,p)
print('ok')`;
        void runGuestHelper(py,[],data.jpeg).catch(()=>{});
      }
      return;
    }
    if(data.checkpoint==='resume'&&phase==='saved'){
      phase='restoring';
      touchClock=null;
      vm=await open(saved);
      releaseSnapshot(saved);
      verifyVm(true);
      saved=null;
      watch(vm);
      attach(vm);
    }else if(phase==='running'&&push){
      if(data.checkpoint==='save'){
        phase='saving';
        const persist=typeof LAB_OPFS_CKPT!=='undefined'&&LAB_OPFS_CKPT;
        let persisted=false,opfsBytes=0,warning='';
        try{
          if(installer.busy)throw Error('Wait for the app installer to finish');
          if(!push.idle())throw Error('Wait for the gesture to finish');
          if(reentry){await reentry.stop();reentry=null;}
          saved=await checkpoint(vm,gpu,{dropCaches:persist});
          flushOpfsCaches(jitModules,shaderCache,pipelineCache);
          if(persist){
            try{
              const res=await saveOpfsCheckpoint({
                snapshot:saved,disks,gpu,stamp,online:activeOnline,
                cpus:activeCpus,memoryMiB:activeMemMiB,
              });
              persisted=true;
              opfsBytes=res.totalBytes;
            }catch(err){
              warning=err?.message||String(err);
              emit('tty','\n[Snapshot] Local browser persistence skipped: '+warning+'\n');
            }
          }
        }catch(e){
          phase='running';
          emit('refused',e.message);
          return;
        }
        phase='saved';
        vm=push=null;
        closeCheckpointPool();
        emit('saved',{bytes:saved.memory.byteLength,persisted,opfsBytes,warning});
      }else{
        reentry?.input(data);
        traceFrame?.('input.receive',data.phase??-1,data.at?data.at-frameTrace.timeOrigin:0,data.inputSeq);
        if(gpu.inputStats&&data.inputSeq!==undefined)gpu.inputStats.inputSeq=data.inputSeq;
        push(data);
      }
    }
  }
  // Accept lifecycle notifications during the cold boot too, before the
  // panel socket is ready for input.
  self.onmessage=e=>control(e).catch(fail);
  emit('start',backend);
  if(uk){
    if(LAB_KW_COUNTERS&&system)setInterval(()=>{
      if(phase!=='running'||!vm)return;
      const cpu=cpuCounters(vm.stats(),LAB_KW_PAIRS);
      if(cpu)console.log('LABCPU '+JSON.stringify({at:performance.timeOrigin+performance.now(),cpu}));
    },200);
    if(LAB_ACTIVITY&&system)activityLog(()=>phase==='running'?vm?.stats():undefined);
    const bootKernel=(LAB_PROFILE||LAB_ACTIVITY)&&system?profiledKernel:createKernel;
    // The local builds already contain the SMP kernel and use the Zig
    // build-time threshold. The pinned bundle still serves one-core tests.
    const kernel=(LAB_SMP_BUILD&&system)||LAB_JIT_BUDGET===stockBudget?binaries.kernel:
      await tuneKernel(binaries.kernel,!!system,LAB_JIT_BUDGET);

    if(system&&resumeSaved){
      const tResume=performance.now();
      const loaded=await loadOpfsCheckpoint({disks,gpu,stamp});
      activeCpus=loaded.cpus;
      activeMemMiB=loaded.memoryMiB;
      checkGuestVm({cpus:activeCpus,ramMiB:activeMemMiB},!hostProfile.adaptive);
      activeOnline=loaded.online;
      const devices=[
        block(disks,2,data.size,loaded.diskStates[0]),
        block(disks,1,root.size,loaded.diskStates[1]),
        block(disks,0,3*2**30,loaded.diskStates[2]),
      ];
      if(LAB_IO_POOL){
        const ioPool=createIoPool(disks,io,{
          workers:hostProfile.ioWorkers,
          adaptive:LAB_ADAPTIVE_IO,
          hybrid:typeof LAB_IO_HYBRID!=='undefined'&&LAB_IO_HYBRID,
          demandFirst:typeof LAB_IO_DEMAND_FIRST!=='undefined'&&LAB_IO_DEMAND_FIRST,
          opfsCacheMiB,
          stamp,
        });
        ioPool.wrapDevice(devices[0],2);
        ioPool.wrapDevice(devices[1],1);
      }
      if(LAB_ASYNC)waitForReply(devices[2],gpu.link);
      open=restore=>bootKernel({kernel,restore,initrd:null,cpus:activeCpus,memoryMiB:activeMemMiB,memoryFallbackMiB:[],
        disks:devices,
        sound:typeof LAB_AUDIO!=='undefined'&&LAB_AUDIO?createWorkerSoundBridge((msg,transfer)=>postMessage(msg,transfer)):undefined,
        net:!activeOnline?undefined:LAB_RELAY?relayNetwork(status=>emit('network',status)):
          fetchRoutes(undefined,publicRoutes(status=>emit('network',status))),
        cmdline:'console=hvc0 root=/dev/wdb ro rootfstype=ext4 init=/bin/sh random.trust_cpu=on zram.num_devices=3',
        onOutput:output});
      vm=await open(loaded.snapshot);
      releaseSnapshot(loaded.snapshot);
      verifyVm(true);
      live=true;
      if(LAB_GPU_RESIDENT)gpu.fastGpuSubmit=true;
      emit('tty',`[Snapshot] Restored saved browser session in ${((performance.now()-tResume)/1000).toFixed(2)} s (${activeCpus} vCPUs, ${activeMemMiB} MiB RAM)\n`);
      setInterval(()=>{
        if(!vm||phase!=='running')return;
        const stats=vm.stats();
        const {posted=0,sent=0}=gpu.inputStats??{};
        emit('stats',{cores:stats.cpus,compiled:stats.jit?.compiled,failed:stats.jit?.failed,live:stats.jit?.live,
          posted,sent,relay:gpu.link.serial,updates:gpu.display?.sequence??0,
          time:Math.round(stats.uptimeMs/1000),read:Math.round(disks.bytesRead/2**20),dirty:Math.round(disks.dirty/2**20)});
      },15000);
      emit('boot',backend);
      watch(vm);
      attach(vm,true);
      return;
    }

    const devices=[block(disks,2,data.size),block(disks,1,root.size),block(disks,0,3*2**30)];
    if(system&&LAB_IO_POOL){
      const ioPool=createIoPool(disks,io,{
        workers:hostProfile.ioWorkers,
        adaptive:LAB_ADAPTIVE_IO,
        hybrid:typeof LAB_IO_HYBRID!=='undefined'&&LAB_IO_HYBRID,
        demandFirst:typeof LAB_IO_DEMAND_FIRST!=='undefined'&&LAB_IO_DEMAND_FIRST,
        opfsCacheMiB,
        bootManifest,
        stamp,
      });
      ioPool.wrapDevice(devices[0],2);
      ioPool.wrapDevice(devices[1],1);
    }else if(system&&LAB_PARALLEL_IO){
      parallelReads(devices[0],disks,2,io,LAB_READ_AHEAD);
      parallelReads(devices[1],disks,1,io,LAB_READ_AHEAD);
    }
    if(system&&LAB_ASYNC)waitForReply(devices[2],gpu.link);
    open=restore=>bootKernel({kernel,restore,initrd:null,cpus:activeCpus,memoryMiB:activeMemMiB,
      memoryFallbackMiB:restore||!system?[]:hostProfile.memoryFallbackMiB,
      disks:devices,
      sound:system&&typeof LAB_AUDIO!=='undefined'&&LAB_AUDIO?createWorkerSoundBridge((msg,transfer)=>postMessage(msg,transfer)):undefined,
      net:!online?undefined:LAB_RELAY?relayNetwork(status=>emit('network',status)):
        fetchRoutes(undefined,publicRoutes(status=>emit('network',status))),
      cmdline:'console=hvc0 root=/dev/wdb ro rootfstype=ext4 init=/bin/sh random.trust_cpu=on zram.num_devices=3',
      onOutput:output});
    vm=await open();
    verifyVm();
    watch(vm);
    if(LAB_PROFILE&&system){
      setTimeout(()=>vm&&phase==='running'&&snapshot(vm).catch(fail),12000);
      setInterval(()=>vm&&phase==='running'&&snapshot(vm).catch(fail),60000);
    }
    write=s=>vm.write(s);
  }else{
    const {exports}=await instantiate(binaries.kernel,{disks,jitBudget:144<<20});
    const machine=new Machine(exports,{devices:DEV.NET,ramSize:BigInt(mem)<<20n,nowSecs:BigInt(Math.floor(Date.now()/1000)),cpus:1});
    machine.addPageDisk(3*2**30,0);
    machine.addPageDisk(root.size,1,true);
    machine.addPageDisk(data.size,2);
    machine.loadLinux(linux,null,'console=ttyAMA0 earlycon=pl011,0x9000000 root=/dev/vdb ro rootfstype=ext4 init=/bin/sh random.trust_cpu=on');
    machine.setJit(192,24);
    write=s=>machine.consoleWrite(s);
    const tick=new MessageChannel();
    tick.port1.onmessage=()=>{
      try{
        const end=performance.now()+4;
        do{
          const serial=gpu?.link.serial;
          const state=machine.run(gpu?.link.active?120000:1000000);
          const bytes=machine.consoleRead();
          if(bytes.length)output(bytes);
          if(state!=='Idle'&&state!=='Budget')throw Error('Vetro '+state);
          if(state==='Idle'||serial!==gpu?.link.serial)break;
        }while(performance.now()<end);
        tick.port2.postMessage(0);
      }catch(e){fail(e);}
    };
    tick.port2.postMessage(0);
  }
  await until(/# /);
  emit('shell',backend);
  await until(/LAB21/,'stty -echo; echo LAB$((20+1))');
  let seq=0;
  async function run(label,cmd){
    const marker='LAB'+(++seq)+'END=';
    if(label==='foundation')foundationMarks={};
    const start=performance.now();
    const out=await until(new RegExp(marker+'[0-9]+[\\r\\n]'),cmd+'\necho '+marker+'$?');
    const ms=performance.now()-start;
    const status=Number(out.split(marker)[1].match(/^\d+/)[0]);
    let detail;
    try{detail=check(label,out,status,gpuLog);}catch(e){emit('tty',out.slice(-2000));throw e;}
    if(foundationMarks){
      const {async,after,timer}=foundationMarks;
      detail={startupMs:async-start,dispatchWaitMs:after-async,timerMs:timer-after,finishMs:ms-(timer-start)};
      foundationMarks=null;
      if(!Object.values(detail).every(t=>Number.isFinite(t)&&t>=0))throw Error('Missing Foundation milestone');
    }
    emit('sample',{label,ms,status,read:disks.bytesRead,dirty:disks.dirty,detail});
  }
  await run('setup',`export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root
ulimit -c 0
mount -t proc proc /proc && mount -t sysfs sysfs /sys
for p in /tmp /run /var/log /var/tmp /root; do mount -t tmpfs tmpfs "$p"; done
mkdir -p /dev/shm /dev/pts
mount -t tmpfs tmpfs /dev/shm
mount -t devpts devpts /dev/pts
${uk?'ln -s /dev/wdc /dev/vdc':''}
if [ -b /dev/zram0 ]; then
  echo 0 >/proc/sys/vm/page-cluster 2>/dev/null || true
  echo 20 >/proc/sys/vm/swappiness 2>/dev/null || true
  echo 0 >/proc/sys/vm/compaction_proactiveness 2>/dev/null || true
  for z in zram0 zram1 zram2; do
    [ -b "/dev/$z" ] || continue
    echo lz4 >"/sys/block/$z/comp_algorithm" 2>/dev/null || true
    echo 536870912 >"/sys/block/$z/disksize" 2>/dev/null || continue
    mkswap "/dev/$z" >/dev/null 2>&1 && (swapon -p 100 "/dev/$z" 2>/dev/null || swapon "/dev/$z" 2>/dev/null) || true
  done
fi
ip link set lo up
mount -t ext4 -o noatime,commit=120 /dev/${uk?'w':'v'}da /data && test -x /data/root/sbin/launchd`);

  if(online)await run('network',networkSetup);
  await run('ikernel',install+' && export PATH=/tmp:$PATH && test "$(command -v ikernel)" = /tmp/ikernel');
  await run('p0probe',probe+' && /tmp/p0');
  for(let i=0;i<rounds;i++){
    await run('df','ikernel --root /data/root /bin/df -h');
    await run('vm_stat','ikernel --root /data/root /usr/bin/vm_stat');
  }
  if(!system){
    await run('copy',extra+' && cp /tmp/foundation /data/root/bin/tab-foundation');
    await run('foundation','ikernel --root /data/root /bin/tab-foundation');
  }
  // The app normally checks a virtio serial. kwblk has no such serial.
  // Both workers map their own private scratch disk to this path.
  const test=runMetal.split('\nif [ $? = 0 ]')[0].replace('test "$(cat /sys/block/vdc/serial)" = vetro-disk0','test -b /dev/vdc');
  if(!test.includes('test -b /dev/vdc')||!test.trim().endsWith(')'))throw Error('Unexpected Metal setup');
  await run('metal',test);
  // Clear synthetic self-test liveGlass before live iOS boot so boot-settled,
  // post-boot JIT thresholds, and OPFS cache flushes wait for real iOS glass.
  gpu.liveGlass=false;
  live=true;
  if(system&&LAB_GPU_RESIDENT)gpu.fastGpuSubmit=true;
  if(system){
    if(LAB_STAMPS&&!alternate){
      touchClock=await calibrate(()=>until(/LABUPTIME=[^\r\n]*[\r\n]/,
        'read -r up rest </proc/uptime; echo "LABUPTIME=$up"'));
      emit('tty',touchClock?'[Panel] Touch clock uncertainty '+touchClock.uncertainty.toFixed(2)+' ms\n':
        '[Panel] Touch clock unavailable, using arrival times\n');
    }
    const zramCheck=await until(/ZRAM_STATUS=[^\r\n]*[\r\n]/,'awk "/zram/{s+=\\$3} END{printf \\"ZRAM_STATUS=%d\\n\\", int(s/1024)}" /proc/swaps 2>/dev/null || echo "ZRAM_STATUS=0"');
    const zramMiB=Number((zramCheck.match(/ZRAM_STATUS=(\d+)/)||[])[1]||0);
    if(zramMiB>0){
      zramActive=true;
      emit('tty',`[VM] zram ${zramMiB} MiB LZ4 swap active\n`);
    }
    await run('kwbox',extra);
    await run('vsock',`/tmp/kwbox tty serve &
if [ "$(nproc 2>/dev/null || echo 1)" -ge 8 ]; then
  for mp in $(ps -eo pid=,comm= | awk '$2=="metal-link"{print $1}'); do
    renice -n -10 -p "$mp" >/dev/null 2>&1 || true
  done
fi
cat /proc/meminfo | head; cat /sys/devices/system/cpu/online`);
    // Occasional snapshots during boot distinguish memory pressure from
    // waiting on a WebGPU pipeline. Keep heavy ps scans out of normal runs.
    write(`( for n in $(seq 1 12); do sleep 60
      awk '/MemAvailable:/{print "[VM] Available RAM", int($2/1024), "MiB"}' /proc/meminfo
      ${LAB_PROFILE?'ps -eo pcpu=,rss=,comm= --sort=-pcpu 2>/dev/null | head -5; ps -eo state=,comm=,wchan= | grep -E "SpringBoard|MobileTimer|Preferences|backboardd|metal-link"':''}
    done ) &\n`);
    // Match the system boot's early priority hint. It runs only in the
    // disposable system guest, and is absent from both comparison guests.
    // The accelerated guest sets these hints at exec, before a process
    // creates its threads. It does not need a second scheduling policy.
    if(!LAB_FAST||alternate)write(`( for n in $(seq 1 36); do sleep 5; ps -eo pid=,ni=,comm= | awk '$2==0 && $3~/^(SpringBoard|backboardd|runningboardd|iconservicesage|lsd|containermanage|cfprefsd|notifyd|logd|launchd)$/ {print $1}' | xargs -r renice -n -5 -p >/dev/null 2>&1; done ) &\n`);
    setInterval(()=>{
      if(!vm||phase!=='running')return;
      const stats=vm.stats();
      const {posted=0,sent=0}=gpu.inputStats??{};
      emit('stats',{cores:stats.cpus,compiled:stats.jit?.compiled,failed:stats.jit?.failed,live:stats.jit?.live,
        posted,sent,relay:gpu.link.serial,updates:gpu.display?.sequence??0,
        time:Math.round(stats.uptimeMs/1000),read:Math.round(disks.bytesRead/2**20),dirty:Math.round(disks.dirty/2**20)});
    },15000);
    emit('boot',backend);
    // Keep Carryseed's normal workaround for asynchronous layer draws
    // unless explicitly testing Core Animation's default on virtual Metal.
    const layers=LAB_CA_ASYNC&&!alternate?'':' --guest-env CA_DISABLE_ASYNCHRONOUS=1';
    // The directory keyboard uses QuartzCore's third mask attachment
    // (path_clear_frag_lph). Use its own path rasterizer until the Metal
    // bridge implements that path family. Glass stays on the GPU.
    const paths=online?' --guest-env CA_DISABLE_GPU_PATH_FILLER=1':'';
    const useRenderBox=typeof LAB_RENDERBOX!=='undefined'&&LAB_RENDERBOX&&!(typeof LAB_RB_ICONS!=='undefined'&&LAB_RB_ICONS);
    const activeMetalFlags=effectiveMetalFlags(gpu,useRenderBox);
    const v31Flags=ikernelV31Args(alternate);
    const cmd=(LAB_LATENCY&&!alternate?'taskset 2 ':'')+'ikernel --root /data/root '+activeMetalFlags+v31Flags+
      (liveTimeline||(typeof LAB_LOG_FRAMES!=='undefined'&&LAB_LOG_FRAMES)?' --log frames':'')+(LAB_REDUCED?' --phone-display 780x1688@2':'')+
      ' --refresh '+LAB_REFRESH+' --panel-port 27042'+layers+paths+
      ' --guest-env CA_DISABLE_COMPRESSED_CG_IMAGES=1 /sbin/launchd; echo BOOTEXIT=$?';
    const msg=await until(/panel link on|BOOTEXIT=/,cmd);
    if(msg.includes('BOOTEXIT='))throw Error('launchd exited');
    attach(vm);
    return;
  }
  emit('done',backend);
}
let started=false;
self.onmessage=e=>{
  if(e.data?.type==='resize'){
    pendingResize=e.data;
    if(activeGpu?.display?.offscreen)activeGpu.display.resizeOffscreen(e.data.width,e.data.height);
    else if(activeGpu)activeGpu.pendingResize=e.data;
    return;
  }
  if(started)return;
  started=true;
  start(e.data).catch(fail);
};
