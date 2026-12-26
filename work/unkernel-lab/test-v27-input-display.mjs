// SPDX-License-Identifier: AGPL-3.0-only
// Node-only browser and WebGPU fixtures. No guest disks or guest boot.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createMultiTouchBridge,mapScreenPoint} from './device-bridges.mjs';
import {checkGuestVm,selectHostProfile} from './host-scaling.mjs';
import {MetalDisplay} from '../app/metal-display.mjs';
import {MetalCommands} from '../app/metal-commands.mjs';
import {VirtualMetal} from '../app/virtual-metal.mjs';
import {MetalLink} from '../app/guest-metal.mjs';

function clock(){
  const timers=new Map();
  let time=0,id=0;
  return {
    performance:{now:()=>time},
    setTimeout(fn,ms){timers.set(++id,{fn,at:time+ms});return id;},
    clearTimeout(id){timers.delete(id);},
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

// Run the actual UI listeners in isolation from the browser-only SDK.
const ui=readFileSync(new URL('./ui.mjs',import.meta.url),'utf8');
function panel(flags={}){
  const handlers={},posted=[],time=clock();
  const addEventListener=(name,fn)=>{handlers[name]=fn;};
  const canvas={addEventListener,setPointerCapture(){},getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})};
  const control=e=>posted.push(structuredClone(e));
  const env={...time,...flags,canvas,control,cacheControl:control,createMultiTouchBridge,mapScreenPoint,
    screenOrient:1,LAB_STAMPS:true,eventTime:e=>e.timeStamp,$:()=>canvas,releaseHeldKeys(){},
    window:{addEventListener},document:{addEventListener,hidden:false},pointer:null};
  runInNewContext(ui.slice(ui.indexOf('function coalesceInput('),ui.indexOf('function showTable('))+'\nsend=orderedInput;',env);
  const pointer=(name,x,y,at)=>handlers['pointer'+name]({pointerId:1,clientX:x,clientY:y,timeStamp:at});
  const touch=(name,at,...points)=>handlers['touch'+name]({timeStamp:at,preventDefault(){},
    changedTouches:points.map(([identifier,clientX,clientY])=>({identifier,clientX,clientY}))});
  return {...time,posted,pointer,touch,env,handlers};
}

test('default 8 ms and configured 4 ms retain the latest real sample and original event time',()=>{
  for(const [ms,flags] of [[8,{}],[4,{LAB_INPUT_COALESCE_MS:'4'}],[8,{LAB_INPUT_COALESCE_MS:-1}]]){
    const p=panel(flags);
    p.pointer('down',10,20,1.125);
    p.pointer('move',11,21,2.25);
    p.advance(1);
    p.pointer('move',12,22,3.5);
    p.advance(1);
    p.pointer('move',13,23,4.75);
    p.advance(ms-2.01);
    assert.deepEqual(p.posted.map(e=>e.at),[1.125,2.25]);
    p.advance(.02);
    assert.deepEqual(p.posted.at(-1),{phase:1,x:.13,y:.23,at:4.75,inputSeq:3});
    assert.equal(p.timers.size,0);
  }
});

for(const axis of ['X','Y'])test(axis+' reversal immediately flushes both points, even with motion on the other axis',()=>{
  const p=panel();
  const point=(phase,x,y,t)=>p.pointer(phase,axis==='X'?x:y,axis==='Y'?x:y,t);
  point('down',10,50,100);
  point('move',20,51,101.2);
  p.advance(1);
  point('move',25,52,102.4);
  point('move',35,53,102.6);
  assert.equal(p.posted.length,2);
  p.advance(1);
  point('move',34,78,103.75);
  assert.deepEqual(p.posted.map(e=>[e.inputSeq,e.at,e[axis.toLowerCase()]]),
    [[1,100,.1],[2,101.2,.2],[3,102.6,.35],[4,103.75,.34]]);
  assert.equal(p.timers.size,0);
  point('move',32,80,104);
  p.advance(10,true); // A late timer must not discard the turning point.
  point('move',33,83,115);
  point('move',31,84,116);
  point('up',31,84,117);
  p.advance(50);
  assert.deepEqual(p.posted.slice(4).map(e=>[e.inputSeq,e.phase,e.at]),[[5,1,104],[6,1,115],[7,1,116],[8,2,117]]);
});

test('0 ms and timeline pass every point, reversal off retains the old trailing sample policy',()=>{
  for(const mode of ['zero','timeline','off']){
    const p=panel({LAB_INPUT_COALESCE_MS:mode==='zero'?'0':8,LAB_REVERSAL_FLUSH:'0'});
    p.env.window.labTimeline=mode==='timeline';
    p.pointer('down',1,20,10);
    p.pointer('move',5,20,11);
    p.pointer('move',7,20,12);
    p.pointer('move',6,20,13);
    assert.equal(p.posted.length,mode==='off'?2:4);
    p.pointer('cancel',6,20,14);
    p.advance(80);
    assert.deepEqual(p.posted.map(e=>e.at),mode==='off'?[10,11,13,14]:[10,11,12,13,14]);
    assert.equal(p.posted.at(-1).phase,3);
    p.pointer('down',5,30,20);
    p.pointer('move',7,30,21);
    assert.equal(p.posted.at(-1).at,21);
    assert.equal(p.timers.size,0);
  }
});

test('two native contacts share a chronological sequence and preserve independent turns',()=>{
  const p=panel();
  p.touch('start',1,[98,10,20],[23,40,50]);
  p.touch('move',2,[98,12,20],[23,40,55]);
  p.touch('move',3,[98,13,20]);
  p.touch('move',4,[23,40,57]);
  p.touch('move',5,[98,15,20]);
  p.touch('move',6,[98,14,20]);
  p.touch('move',7,[23,40,54]);
  p.touch('end',8,[98,14,20],[23,40,54]);
  p.advance(20);
  assert.deepEqual(p.posted.map(e=>e.at),[1,1,2,2,4,5,6,7,8,8]);
  assert.deepEqual(p.posted.map(e=>e.finger),[0,1,0,1,1,0,0,1,0,1]);
  assert.deepEqual(p.posted.map(e=>e.inputSeq),p.posted.map((_,i)=>i+1));
});

test('only hidden visibility changes and pagehide notify the worker, after any pending move',()=>{
  const p=panel();
  p.handlers.visibilitychange();
  assert.deepEqual(p.posted,[]);
  p.pointer('down',0,0,1);p.pointer('move',1,1,2);p.pointer('move',2,2,3);
  p.env.document.hidden=true;
  p.handlers.visibilitychange();
  p.handlers.pagehide();
  p.advance(10);
  assert.deepEqual(p.posted.slice(2),[{phase:1,x:.02,y:.02,at:3,inputSeq:3},{flushOpfs:true},{flushOpfs:true}]);
});

test('a later key cannot overtake a pending move and the next press starts a new direction history',()=>{
  const p=panel({LAB_INPUT_COALESCE_MS:4});
  p.pointer('down',8,20,1);
  p.pointer('move',9,20,2);
  p.pointer('move',10,20,3);
  p.env.send({key:5});
  p.pointer('up',10,20,4);
  p.pointer('down',50,20,5);
  p.pointer('move',49,20,6);
  p.pointer('move',48,20,7);
  assert.deepEqual(p.posted.map(e=>e.at??'key'),[1,2,3,'key',4,5,6]);
  p.advance(4);
  assert.equal(p.posted.at(-1).at,7);
  assert.deepEqual(p.posted.map(e=>e.inputSeq),[1,2,3,4,5,6,7,8]);
});

// Exercise the worker's saved-session branch and real control dispatcher with
// fake device boundaries. Only the imports are replaced, no guest code runs.
const worker=readFileSync(new URL('./worker.mjs',import.meta.url),'utf8');
async function restored(flags={},options={}){
  const time=clock(),events=[],pulses=[],inputs=[],flushes=[];
  const vm={memoryMiB:3840,stats:()=>({cpus:16}),exited:new Promise(()=>{}),
    kernel:{holdForCommit(){}},snapshot:async opts=>{pulses.push(opts);}};
  const gpu={gpu:{lost:new Promise(()=>{}),addEventListener(){}},link:{},displayWaits:new Map(),inputStats:{}};
  const file={size:4096,slice:()=>Uint8Array.of(0x53,0xef).buffer};
  const asset=new Uint8Array(4),self={addEventListener(){}};
  const cache=name=>({flush:n=>flushes.push([name,n])});
  const push=e=>inputs.push(e);
  push.idle=()=>true;
  const env={...time,self,TextDecoder,FileReaderSync:class{readAsArrayBuffer(b){return b;}},
    setInterval(){},postMessage:e=>events.push(e),selectHostProfile,checkGuestVm,
    LAB_TIMELINE:false,LAB_CPUS:16,LAB_SYSTEM_MIB:3840,LAB_IO_POOL:false,LAB_TELEMETRY:false,
    LAB_ADAPTIVE_IO:false,LAB_READ_AHEAD:false,LAB_ROWS:false,LAB_GPU_RESIDENT:true,LAB_BATCH:true,
    LAB_MODULE_KIB:0,LAB_SHARE:false,LAB_WORDS:false,LAB_PHASE:false,LAB_OPFS_JIT:true,LAB_POOL:false,
    LAB_OPFS_SHADERS:true,LAB_OPFS_PIPELINES:true,LAB_RELAY:false,LAB_KW_COUNTERS:false,
    LAB_PROFILE:false,LAB_ACTIVITY:false,LAB_SMP_BUILD:true,LAB_ASYNC:false,
    LocalDisks:class{transfer(){}},setupMetalDisk:async()=>gpu,astcDecoder(){},gpuAstcDecoder(){},prewarmYCbCr(){},
    openOpfsShaderCache:async()=>cache('shaders'),openOpfsPipelineCache:async()=>cache('pipelines'),
    setShaderCache(){},setPipelineCache(){},hashBytes:()=>'',moduleState:{},isTouchActive:()=>false,
    beginModules(a,b,c,d,opts){env.opts=opts;},jitModules:{notifyOpfsFlush:()=>flushes.push('jit')},
    ipaScript:'',createInstaller:()=>({busy:false}),block(){},createKernel:async()=>vm,
    loadOpfsCheckpoint:async()=>({cpus:16,memoryMiB:3840,diskStates:[{},{},{}],snapshot:{}}),
    async connect(current,device,emit,ready){device.display={};ready(push);},
    async checkpoint(){flushes.push('checkpoint');return {memory:asset};},closeCheckpointPool(){},...flags};
  runInNewContext(worker.slice(worker.indexOf('const reader=')),env);
  await env.start({files:[null,file,file],system:true,backend:'unkernel',rounds:1,resumeSaved:true,
    binaries:{ikernel:asset,probe:asset,kwbox:asset,kernel:asset},...options});
  const send=async data=>{
    await self.onmessage({data:{...data,type:'input'}});
    assert.deepEqual(events.filter(e=>e.type==='error'),[]);
  };
  return {...time,send,env,vm,gpu,pulses,events,inputs,flushes,push};
}

test('undefined v27 options and explicit zero leave re-entry, timing and direct presentation off',async()=>{
  for(const flags of [{},{LAB_INSTANT_REENTER:'0',LAB_DIRECT_PRESENT_FAST:'0',LAB_METAL_TIMING:'0'}]){
    const r=await restored(flags);
    r.advance(30000);
    assert.deepEqual(r.pulses,[]);
    assert.equal(r.timers.size,0);
    assert.equal(r.gpu.display.directPresentFast,false);
    assert.equal(r.gpu.metalTiming,undefined);
    assert.equal(r.env.opts.tfBeforeInstall,false);
    assert.equal(r.env.opts.opfsJitProfile,false);
  }
});

test('Instant Boot parks once in place after the tier-up delay and always continues',async()=>{
  const r=await restored({LAB_INSTANT_REENTER:'1',LAB_TF_BEFORE_INSTALL:true,LAB_OPFS_JIT_PROFILE:'1'},
    {directPresentFast:'1',metalTiming:1,batchFences:true,fastShadow:true});
  assert.ok(r.gpu.display.directPresentFast&&r.gpu.batchFences&&r.gpu.link.fastShadow);
  assert.ok(r.env.opts.tfBeforeInstall&&r.env.opts.opfsJitProfile);
  assert.equal(r.gpu.display.metalTiming,r.gpu.metalTiming);
  r.advance(2999);
  assert.equal(r.pulses.length,0);
  r.advance(1);
  const [opts]=r.pulses;
  assert.equal(opts.inPlace,true);
  assert.equal(opts.dropCaches,false);
  assert.equal(opts.commit(),undefined);
  assert.equal(opts.hold(),'continue');
  r.advance(60000);
  assert.equal(r.pulses.length,1);
  assert.equal(r.timers.size,0);
});

test('a legacy snapshot API never receives a commit that could stop the guest',async()=>{
  let attempts=0;
  const legacy={memoryMiB:3840,stats:()=>({cpus:16}),exited:new Promise(()=>{}),
    kernel:{},snapshot(){attempts++;}};
  const r=await restored({createKernel:async()=>legacy},{instantReenter:'1',tfBeforeInstall:'1',opfsJitProfile:1});
  r.advance(10000);
  assert.equal(attempts,0);
  assert.equal(r.timers.size,0);
  assert.ok(r.env.opts.tfBeforeInstall&&r.env.opts.opfsJitProfile);
});

test('a held finger, input queue, activity flag and Metal traffic defer the pulse without losing input',async()=>{
  const r=await restored({LAB_INSTANT_REENTER:true});
  await r.send({phase:0,finger:0,inputSeq:1,at:121});
  await r.send({phase:0,finger:1,inputSeq:2,at:123});
  await r.send({phase:2,finger:0,inputSeq:3,at:132});
  r.advance(6500);
  assert.equal(r.pulses.length,0);
  await r.send({phase:3,finger:1,inputSeq:4,at:8000});
  assert.deepEqual(r.inputs.map(e=>e.at),[121,123,132,8000]);
  assert.equal(r.gpu.inputStats.inputSeq,4);
  r.advance(1000);
  r.push.idle=()=>false;r.advance(500);
  r.push.idle=()=>true;r.env.isTouchActive=()=>true;r.advance(500);
  r.env.isTouchActive=()=>false;r.gpu.link.active=true;r.advance(500);
  assert.equal(r.pulses.length,0);
  r.gpu.link.active=false;r.gpu.displayWaits.set(1,{});r.advance(500);
  r.gpu.displayWaits.clear();
  r.env.moduleState.touchActive=new Int32Array(new SharedArrayBuffer(8));
  Atomics.store(r.env.moduleState.touchActive,1,1);
  r.advance(500);
  assert.equal(r.pulses.length,0);
  Atomics.store(r.env.moduleState.touchActive,1,0);
  r.advance(500);
  assert.equal(r.pulses.length,1);
});

test('a refused in-place park is nonfatal and is never retried',async()=>{
  const r=await restored({LAB_INSTANT_REENTER:1});
  let attempts=0;
  r.vm.snapshot=async()=>{attempts++;throw Error('device busy');};
  r.advance(3000);
  await r.send({key:5});
  r.advance(30000);
  assert.equal(attempts,1);
  assert.ok(r.events.some(e=>e.type==='tty'&&e.value.includes('device busy')));
});

test('page lifecycle and checkpoint drain every cache, cancel re-entry and never enter the panel queue',async()=>{
  const r=await restored({LAB_INSTANT_REENTER:1});
  const all=['jit',['shaders',Infinity],['pipelines',Infinity]];
  await r.send({flushOpfs:true});
  await r.send({checkpoint:'save'});
  await r.send({checkpoint:'resume'});
  r.advance(30000);
  assert.deepEqual(r.pulses,[]);
  assert.deepEqual(r.flushes,[...all,'checkpoint',...all]);
  assert.deepEqual(r.inputs,[]);
});

test('JIT flush export is optional and a broken cache cannot suppress the others',async()=>{
  const r=await restored({jitModules:{},openOpfsShaderCache:async()=>({flush(){throw Error('storage unavailable');}})});
  await r.send({flushOpfs:true});
  r.env.jitModules.notifyOpfsFlush=async()=>{throw Error('shard closed');};
  await r.send({flushOpfs:true});
  assert.deepEqual(r.flushes,[['pipelines',Infinity],['pipelines',Infinity]]);
});

test('a concurrent checkpoint waits for the in-place pulse to finish',async()=>{
  const r=await restored({LAB_INSTANT_REENTER:1});
  let release;
  r.vm.snapshot=()=>new Promise(resolve=>{release=resolve;});
  r.advance(3000);
  const save=r.send({checkpoint:'save'});
  assert.deepEqual(r.flushes,[]);
  release();
  await save;
  assert.equal(r.flushes[0],'checkpoint');
});

test('v27 kernel Instant Boot prefers the zero-EINTR bit-16 doorbell over in-place park',async()=>{
  let bells=0;
  const r=await restored({
    LAB_INSTANT_REENTER:1,
    LAB_ENGINE:'v27',
    jitModules:{notifyOpfsFlush(){},ringInstantReenter(){bells++;return true;}},
  });
  r.advance(3000);
  assert.equal(bells,1);
  assert.deepEqual(r.pulses,[]);
  assert.ok(r.events.some(e=>e.type==='tty'&&e.value.includes('Re-entry doorbell')));
});

globalThis.GPUTextureUsage={COPY_SRC:1,COPY_DST:2,TEXTURE_BINDING:4,STORAGE_BINDING:8,RENDER_ATTACHMENT:16};
globalThis.GPUBufferUsage={COPY_SRC:4,COPY_DST:8,INDEX:16,VERTEX:32,UNIFORM:64,STORAGE:128};
globalThis.GPUMapMode={READ:1};
const descriptor=readFileSync(new URL('../virtual-metal/device.igdv',import.meta.url));
const words=(v,offset,...fields)=>fields.forEach((field,i)=>v.setBigUint64(offset+8*i,BigInt(field),true));
const ints=(v,offset,...fields)=>fields.forEach((field,i)=>v.setUint32(offset+4*i,field,true));
function packet(n,fill){
  const b=new Uint8Array(n);
  fill(new DataView(b.buffer));
  return b;
}
const op=(id,...args)=>packet(8+args.length*8,v=>{ints(v,0,id,v.byteLength);words(v,8,...args);});
const blit=(src,dst)=>Buffer.concat([op(3),op(12295,src,dst,0,0,0,0,1,1),op(4)]);

// Use the real Metal wire decoder, linear writeback and present path. The
// fake queue runs copies at submission and records the exact bytes bound to
// the unchanged OffscreenCanvas shader, before its scale/filter operation.
async function screen({direct=true,fmt=80}={}){
  const events=[],draws=[],frames=[],textures=[];
  let copies=0;
  const width=64,height=2,bpp=fmt===115?8:4,size=width*height*bpp;
  const gpu={
    createBuffer:opts=>({...opts,data:new Uint8Array(opts.size),destroy(){}}),
    createTexture(opts){
      const tex={...opts,width:opts.size[0],height:opts.size[1],dimension:'2d',depthOrArrayLayers:1,
        sampleCount:1,mipLevelCount:1,data:new Uint8Array(size),createView(){return {tex};},destroy(){this.dead=true;}};
      textures.push(tex);
      return tex;
    },
    createBindGroup:({entries})=>entries[0].resource,
    createCommandEncoder({label}={}){
      const actions=[];
      return {
        copyTextureToTexture(a,b){actions.push(()=>{copies++;b.texture.data.set(a.texture.data);});},
        copyTextureToBuffer(a,b){actions.push(()=>b.buffer.data.set(a.texture.data));},
        copyBufferToTexture(a,b){actions.push(()=>b.texture.data.set(a.buffer.data));},
        beginRenderPass(){
          let texture;
          return {setPipeline(){},setBindGroup(_,group){texture=group.tex;},end(){},
            draw(){actions.push(()=>{assert.ok(!texture.dead);draws.push(texture.data.slice());});}};
        },
        finish:()=>()=>{events.push(label?'guest':'canvas');for(const action of actions)action();},
      };
    },
    queue:{submit(list){for(const run of list)run();},onSubmittedWorkDone:async()=>{}},
  };
  const device=new VirtualMetal(gpu,descriptor,()=>{});
  device.gpuResident=device.fastGpuSubmit=true;
  const display=device.display=new MetalDisplay(width,height,frame=>{events.push('shown');frames.push(frame);});
  display.directPresentFast=direct;
  display.metalTiming=device.metalTiming={};
  display.offscreen={gpu,canvas:{width,height},ctx:{getCurrentTexture:()=>({createView(){}})},
    pipeline:{getBindGroupLayout(){}},format:'bgra8unorm'};
  const surface=77;
  display.presentedSurfaces.add(surface);
  const cmd=new MetalCommands(gpu,{id:1,device,validate(){}},()=>{});
  const buffer=2**40+1,dst=buffer+1,src=buffer+2;
  await cmd.control(packet(48,v=>{ints(v,0,517,48);words(v,16,buffer);words(v,32,4096,size);}));
  await cmd.control(packet(120,v=>{
    ints(v,0,521,120);words(v,16,dst);words(v,32,buffer,0,width*bpp);ints(v,56,surface,0,fmt,2,width,height,1,1,1,1);
  }));
  await cmd.control(packet(104,v=>{ints(v,0,519,104);words(v,16,src);ints(v,56,fmt,2,width,height,1,1,1,1);}));
  const source=cmd.objects.get(src),target=cmd.objects.get(dst);
  const paint=async seed=>{
    const bytes=Uint8Array.from({length:size},(_,i)=>(i*31+seed)&255);
    source.handle.data.set(bytes);
    await cmd.execute(blit(src,dst));
    return bytes;
  };
  return {gpu,device,display,cmd,events,draws,frames,textures,surface,source,target,paint,dst,
    get copies(){return copies;},read:()=>cmd.execute(blit(dst,src))};
}

test('direct BGRA and half-float scanout preserve all pixels and the next guest read, with bounded texture reuse',async()=>{
  for(const fmt of [80,115]){
    const fast=await screen({fmt}),copy=await screen({fmt,direct:false});
    for(let i=0;i<12;i++){
      const old=fast.target.handle,expected=await fast.paint(i);
      await copy.paint(i);
      assert.equal(fast.display.gpuFrames.get(77).slot.tex,old);
      assert.notEqual(fast.target.handle,old);
      assert.equal(fast.target.handle,fast.target.allocation.handle);
      assert.equal(fast.target.handle.usage,old.usage);
      assert.deepEqual(fast.target.handle.viewFormats,old.viewFormats);
      assert.equal(fast.copies,2*i+1,'only the actual guest blit');
      assert.equal(copy.copies,2*i+2,'guest blit plus full-resolution staging');
      for(const s of [fast,copy])assert.equal(s.display.present(77),true);
      assert.deepEqual(fast.draws[i],copy.draws[i]);
      assert.deepEqual(fast.draws[i],expected);
      fast.source.handle.data.fill(0);
      await fast.read();
      assert.deepEqual(fast.source.handle.data,expected,'a read reloads the resident linear buffer');
    }
    assert.deepEqual(fast.frames,copy.frames);
    assert.equal(fast.textures.length,4,'source, guest texture, front and back');
    assert.equal(fast.display.metalTiming.directStages,12);
    assert.equal(copy.display.metalTiming.copyStages,12);
    assert.equal(fast.display.metalTiming.canvasSubmits,12);
    assert.ok(fast.display.metalTiming.stageEncodeMs>=0&&fast.display.metalTiming.canvasSubmitMs>=0);
  }
});

test('sRGB, missing sample usage, shared views and mismatched owners keep the independent copy',async()=>{
  for(const reason of ['srgb','usage','view','owner']){
    const s=await screen({fmt:reason==='srgb'?81:80}),t=s.target;
    if(reason==='usage')t.handle.usage&=~GPUTextureUsage.TEXTURE_BINDING;
    if(reason==='view')t.allocation.refs++;
    if(reason==='owner')t.allocation.ownerId++;
    const original=t.handle,expected=await s.paint(13);
    assert.equal(s.copies,2,reason);
    assert.equal(t.handle,original);
    original.data.fill(0);
    assert.equal(s.display.present(77),true);
    assert.deepEqual(s.draws,[expected]);
    assert.equal(s.display.metalTiming.copyStages,1);
  }
});

test('a readback fallback replaces an unpresented direct frame on the same surface',async()=>{
  for(const asyncRead of [false,true]){
    const s=await screen();
    const next=(await s.paint(13)).fill(57);
    const {linear,width,height,allocation}=s.target,buffer=s.cmd.objects.get(linear.id);
    const info={linear,width,height,allocation,buffer,texture:s.target};
    const writes=new Map([[77,info]]),staged=new Map();
    const old=s.display.gpuFrames.get(77).slot;
    if(asyncRead)s.target.handle.usage&=~GPUTextureUsage.COPY_SRC;
    else s.target.format='rgba8unorm';
    assert.equal(s.display.stageGpu({},77,info,staged,s.cmd.objects),false);
    if(asyncRead){
      const read={async mapAsync(){},getMappedRange:()=>next.buffer,unmap(){},destroy(){}};
      s.display.stageAsync(77,info,read,buffer.at,next.length);
      await s.display.pending.get(77).promise;
    }else{
      s.display.stage(writes,buffer.at,next,staged);
      s.display.commit(writes,staged);
    }
    assert.ok(s.display.gpuPool.includes(old));
    assert.equal(s.display.present(77),true);
    assert.deepEqual(new Uint8Array(s.frames[0].pixels),next);
    assert.equal(s.display.present(77),false);
    assert.equal(s.frames.length,1);
    assert.deepEqual(s.draws,[]);
  }
});

test('a failed submit never transfers or pools a guest texture',async()=>{
  const s=await screen(),original=s.target.handle;
  s.gpu.queue.submit=()=>{throw Error('rejected submit');};
  await assert.rejects(s.paint(81),/rejected submit/);
  assert.equal(s.target.handle,original);
  assert.equal(s.display.gpuFrames.size,0);
  assert.equal(s.display.gpuPool.length,1);
  assert.notEqual(s.display.gpuPool[0].tex,original);
  assert.equal(s.display.present(77),false);
});

test('fused wait → present → signal → copied reply stays ordered and a miss never releases the guest',async()=>{
  for(const direct of [false,true]){
    const s=await screen({direct}),{device,events}=s;
    const wait={value:0n},signal={value:0n},large=2n**60n;
    device.ports.set(1,wait);device.ports.set(2,signal);
    const link={wake(slot,b){events.push(['reply',slot,new DataView(b.buffer).getBigUint64(48,true)]);}};
    device.changed=async e=>events.push(['signal',e.value]);
    const present=(surface,value)=>device.packet(link,3,packet(176,v=>{
      ints(v,0,0x4b4c4749,11);ints(v,28,8);words(v,48,surface,0,0,1,large,1000,2,value);
    }));
    assert.equal(await present(77,large+1n),null);
    const expected=await s.paint(4);
    await device.wakeDisplays(link,false);
    assert.deepEqual(events,['guest']);
    assert.equal(device.metalTiming.displayWaits,undefined);
    wait.value=large;
    await device.poll(link);
    assert.equal(device.metalTiming.displayWaits,1);
    assert.ok(device.metalTiming.displayWaitMs>=0);
    assert.equal(device.metalTiming.maxDisplayWaitMs,device.metalTiming.displayWaitMs);
    assert.deepEqual(events,['guest','canvas','shown',['signal',large+1n],['reply',3,3n]]);
    assert.deepEqual(s.draws,[expected]);
    const miss=await present(77,large+2n);
    assert.equal(new DataView(miss.bytes.buffer).getUint32(0,true),0xe00002c7);
    assert.equal(signal.value,large+1n);
    assert.equal(s.frames.length,1);
  }
});

test('delayed draw and resize never see the next owner’s pixels, even after release',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let refresh;
  globalThis.requestAnimationFrame=fn=>{refresh=fn;};
  t.after(()=>{delete globalThis.requestAnimationFrame;});
  const s=await screen();
  s.display.vsync=true;
  const first=await s.paint(3);
  const result=await s.device._completeFusedPresent({},77,{value:0n},1n,true);
  assert.equal(new DataView(result.resp.bytes.buffer).getBigUint64(48,true),3n);
  assert.equal(s.draws.length,0);
  await s.paint(7);
  s.cmd.remove(s.dst);
  s.cmd.disposeTransients();
  refresh();
  s.display.resizeOffscreen(30,40);
  t.mock.timers.tick(100);
  assert.deepEqual(s.draws,[first,first]);
  assert.equal(s.frames.length,1,'resize is not a new guest swap');
});

test('only same-boundary transient batches share a fence and no resource is recycled early',async()=>{
  for(const batchFences of [false,true]){
    const fences=[],released=[];
    const gpu={queue:{onSubmittedWorkDone:()=>new Promise(resolve=>fences.push(resolve))}};
    const device=new VirtualMetal(gpu,descriptor,()=>{});
    Object.assign(device,{batchFences,metalTiming:{}});
    for(let i=0;i<3;i++){
      const commands=new MetalCommands(gpu,{device},()=>{});
      commands.releaseTransient=b=>released.push(b);
      device.clients.set(i,{commands});
      if(i!==1)commands.queueDeferredTransients([i]);
    }
    device.flushDeferredTransients();
    device.flushDeferredTransients();
    const first=fences.length;
    assert.equal(first,batchFences?1:2);
    device.clients.get(0).commands.queueDeferredTransients([3]);
    device.flushDeferredTransients();
    assert.equal(fences.length,first+1);
    assert.deepEqual(released,[]);
    for(const resolve of fences.slice(0,first))resolve();
    await Promise.resolve();
    assert.deepEqual(released,[0,2]);
    fences.at(-1)();await Promise.resolve();
    assert.deepEqual(released,[0,2,3]);
    assert.equal(device.metalTiming.transientFences,first+1);
    assert.equal(device.metalTiming.transientBatches,3);
  }
});

test('cached PFNs need no async lookups and SIMD reuse stops at invalid pages and evictions',async()=>{
  const page=4096,size=64*page,mem=new WebAssembly.Memory({initial:8,maximum:8,shared:true});
  const ram=new Uint8Array(mem.buffer),gen=new Int32Array(new SharedArrayBuffer(4));
  const device={metalTiming:{}},link=new MetalLink(device,()=>{});
  link.enableDirectRam();link.attachDirectRam(mem.buffer,gen,mem);link.directVerified=link.fastShadow=true;
  const frames=Uint32Array.from({length:64},(_,i)=>1+i);
  link._pfnTable(1).set(frames,1);
  let lookups=0;
  const ensure=link._ensurePfns.bind(link);
  link._ensurePfns=(...args)=>{lookups++;return ensure(...args);};
  const cmd=new MetalCommands({},{device,id:1,link},()=>{}),b={at:page,size,handle:new Uint8Array(size)};
  const writes=[];
  const sync=async()=>{
    writes.length=0;
    assert.equal(await link.readBatchShadowDirect(1,[[page,size]],[[b,0]],cmd,(handle,to,src,from,n)=>{
      writes.push([to,n]);handle.set(src.subarray(from,from+n),to);
    },()=>assert.fail('unexpected relay upload')),true);
    return writes;
  };
  assert.deepEqual(await sync(),[[0,size]]);
  link.syncEpoch=1;
  assert.deepEqual(await sync(),[]);
  assert.equal(link.directStats.simdDiffCalls,2);
  cmd._invalidateShadowRange(b,19*page,20*page);
  ram[20*page]=77;
  assert.deepEqual(await sync(),[[19*page,page]]);
  assert.equal(link.directStats.simdDiffReused,63);
  assert.equal(lookups,0);
  assert.equal(device.metalTiming.cachedPfnSpans,3);
  link.post=async()=>new Uint8Array(frames.buffer);
  Atomics.add(gen,0,1);
  ram[page]=42;
  assert.deepEqual(await sync(),[[0,page]]);
  assert.equal(lookups,1);
  assert.equal(link.syncEpoch,0);
  assert.deepEqual(b.handle,ram.slice(page,page+size));
});
