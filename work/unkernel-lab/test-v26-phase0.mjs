// SPDX-License-Identifier: AGPL-3.0-only
// Node-only fixtures. No guest disks, browser boot or GPU required.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {EventEmitter,once} from 'node:events';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Server} from 'node:http';
import {runInNewContext} from 'node:vm';
import {benchOptions,summarizeWindow,todayView} from './bench-fps-v26.mjs';
import {compress,workerSampler} from './host-profile.mjs';
import {selectHostProfile,checkGuestVm} from './host-scaling.mjs';
import {createFrameTrace,frameWriter,frameSnapshot,tracedPanel,traceMetal,traceMainJit,secondaryTraceListener,compilerTraceListener} from './frame-trace.mjs';
import {inputPacket} from '../app/panel.mjs';
import {touchPacket} from './touch-clock.mjs';
import {observeScanout} from './scanout.mjs';
import {MetalDisplay} from '../app/metal-display.mjs';
import {VirtualMetal} from '../app/virtual-metal.mjs';
import {assets,privateSite,tracedLabSite} from './relay/host.mjs';

test('window uses half-open page timestamps, strict and v25 thresholds and zero-frame seconds',()=>{
  const s=summarizeWindow([-1,0,16.9,34.4,52.4,72.4,2000,3000],0,3000);
  assert.deepEqual(s.rawSwapsMs,[0,16.9,34.4,52.4,72.4,2000]);
  assert.deepEqual(s.perSecond,[5,0,1]);
  assert.equal(s.minSecFps,0);
  assert.equal(s.minActiveSecFps,1);
  assert.equal(s.pct60HzIdeal,20);
  assert.equal(s.pct60HzStrict,40);
  assert.equal(s.pct50HzCompat,80);
  assert.ok(!('pct60HzFrames' in s));
  const idle=summarizeWindow([],700,2700);
  assert.equal(idle.minActiveSecFps,0);
  assert.equal(idle.maxGapMs,2000);
  assert.equal(idle.pct60HzStrict,0);
  assert.equal(summarizeWindow([500],50,600).medianDtMs,null);
  assert.throws(()=>summarizeWindow([],50,50));
});

test('benchmark options are opt-in and the intra-period override is validated',()=>{
  assert.deepEqual(benchOptions([],{}),{intraPeriodMs:1800,frameTrace:false,probeHomeX:false,enforceFullVm:false});
  assert.deepEqual(benchOptions(['--probe-home-x','--frame-trace','--intra-period-ms=2600'],{LAB_ADAPTIVE_HOST:'0'}),
    {intraPeriodMs:2600,frameTrace:true,probeHomeX:true,enforceFullVm:true});
  assert.deepEqual(benchOptions([],{LAB_PROBE_HOME_X:'1',LAB_FRAME_TRACE:'1',LAB_INTRA_PERIOD_MS:'2100',LAB_ENFORCE_FULL_VM:'1'}),
    {intraPeriodMs:2100,frameTrace:true,probeHomeX:true,enforceFullVm:true});
  for(const ms of ['-1','0','NaN','Infinity'])assert.throws(()=>benchOptions(['--intra-period-ms='+ms],{}),/positive/);
});

test('Today View requires positive widget landmarks, including loaded content',()=>{
  const pixels=new Uint8ClampedArray(28*60*4);
  const fill=(x0,y0,x1,y1,color)=>{
    for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)pixels.set(color,4*(28*y+x));
  };
  fill(0,0,28,60,[170,30,40]);
  assert.equal(todayView(pixels),false);
  fill(2,18,13,28,[250,250,250]);
  fill(15,18,26,28,[60,100,170]);
  assert.equal(todayView(pixels),false);
  fill(3,31,25,41,[255,255,255]);
  assert.equal(todayView(pixels),true);
  fill(15,18,26,28,[250,250,250]);
  assert.equal(todayView(pixels),false);
});

test('pinned VMs have no fallback even on a small host, while auxiliary pools still scale',()=>{
  const small={navigator:{hardwareConcurrency:4,deviceMemory:4}};
  for(const opts of [{adaptive:false},{enforceFullVm:true}]){
    const p=selectHostProfile(small,{...opts,configuredCpus:8,configuredMemoryMiB:3072});
    assert.deepEqual([p.requestedCpus,p.requestedRamMiB,p.cpus,p.memoryMiB],[8,3072,16,3840]);
    assert.deepEqual(p.memoryFallbackMiB,[]);
    assert.deepEqual([p.ioWorkers,p.jitWorkers],[2,1]);
  }
  for(const env of [{LAB_ADAPTIVE_HOST:'0'},{LAB_ENFORCE_FULL_VM:'1'}]){
    const p=selectHostProfile({...env,...small});
    assert.deepEqual([p.cpus,p.memoryMiB,p.adaptive],[16,3840,false]);
  }
  const big=selectHostProfile({navigator:{hardwareConcurrency:16}},{adaptive:false});
  assert.deepEqual([big.ioWorkers,big.jitWorkers],[4,4]);
  assert.equal(selectHostProfile(small).memoryMiB,2560);
  checkGuestVm({cpus:16,ramMiB:3840},true);
  checkGuestVm({cpus:4,ramMiB:2048},false);
  assert.throws(()=>checkGuestVm({cpus:15,ramMiB:3840},true),/got 15/);
  assert.throws(()=>checkGuestVm({cpus:16,ramMiB:3072},true),/got 16 vCPUs \/ 3072/);
  assert.throws(()=>checkGuestVm({},true),/Missing actual/);
});

const node=(id,functionName,hitCount,children=[],url='wasm://wasm/private')=>
  ({id,callFrame:{functionName,url},hitCount,children});
const profile=(...nodes)=>({nodes,startTime:0,endTime:20000,samples:Array(nodes.reduce((n,x)=>n+x.hitCount,0))});

test('idle detection walks V8 parents but preserves execution below a secondary entry',()=>{
  const p=profile(node(8,'helper',4),node(3,'cpu_startup_entry',1,[7,12]),node(7,'middle',0,[8]),
    node(12,'wasm-function[8]',2),
    node(2,'kw_secondary_entry',2,[3,4,9]),node(4,'user_mode_loop',0,[5,6]),
    node(5,'active_kernel',6),node(6,'wasm-function[89]',8),
    node(9,'memory.atomic.wait32',3,[10],''),node(10,'native',7,[],''),node(11,'unrelated',1));
  const out=compress([p]);
  assert.equal(out.leaves['WASM secondary idle'],19);
  assert.equal(out.leaves['WASM dynamic'],8);
  assert.equal(out.leaves['WASM kernel'],7);
  assert.equal(out.hits,out.samples);
  assert.doesNotMatch(JSON.stringify(out),/private|helper|children/);
});

test('CDP sampler keeps CPU aggregates and separates each secondary and JIT worker',async t=>{
  const c=new EventEmitter(),origin='http://127.0.0.1:1234/private/';
  const targets=['worker','web-cpu-entry','web-cpu-entry','jit-worker','io-worker'].map((name,i)=>({
    type:'worker',url:origin+name+'.js',targetId:String(i),title:'unkernel-cpu'+i,
  }));
  const old=process.env.LAB_CDP_JIT;
  delete process.env.LAB_CDP_JIT;
  t.after(()=>{if(old===undefined)delete process.env.LAB_CDP_JIT;else process.env.LAB_CDP_JIT=old;});
  c.send=async(method,params)=>{
    if(method==='Target.getTargets')return {targetInfos:targets};
    if(method==='Target.attachToTarget')return {sessionId:params.targetId};
    if(method==='Target.sendMessageToTarget'){
      const {id}=JSON.parse(params.message),sessionId=params.sessionId;
      const result={profile:profile(node(1,sessionId==='1'?'kw_secondary_entry':'kw_run',Number(sessionId)+1))};
      c.emit('Target.receivedMessageFromTarget',{sessionId,message:JSON.stringify({id,result})});
    }
  };
  c.detach=async()=>{};
  let record;
  const sampler=await workerSampler({newBrowserCDPSession:async()=>c},origin,3,r=>{record=r;});
  await sampler.start('homeTodayDrag');
  await sampler.stop();
  await sampler.close();
  assert.equal(record.main.hits,1);
  assert.equal(record.secondary.hits,5);
  assert.deepEqual(record.secondaryWorkers.map(p=>p.hits),[2,3]);
  assert.equal(record.secondaryWorkers[0].leaves['WASM secondary idle'],2);
  assert.equal(record.all.workers,3);
  assert.equal(record.all.hits,6);
  assert.deepEqual(record.jitWorkers.map(p=>p.hits),[4]);
  assert.doesNotMatch(JSON.stringify(record),/private/);
});

test('bounded ring preserves the page clock, full-width counters, wrap order and snapshot isolation',()=>{
  const ring=createFrameTrace(3);
  const write=frameWriter(ring),other=frameWriter(structuredClone(ring));
  const start=performance.now();
  write('input.receive',0,1);
  other('guest.submit',2,3,111,200);
  other('displayWait.add',3,42,12,2n**60n+1n,123n);
  write('displayWait.complete',3,42,0,2n**60n+1n,124n);
  const snapshot=frameSnapshot(ring);
  assert.deepEqual([snapshot.capacity,snapshot.total,snapshot.dropped],[3,4,1]);
  assert.deepEqual(snapshot.events.map(e=>e.seq),[2,3,4]);
  assert.equal(snapshot.events[0].commandSeq,111);
  assert.equal(snapshot.events[2].outcome,'timeout');
  assert.equal(snapshot.events[2].requested,'1152921504606846977');
  assert.equal(snapshot.events[2].actual,124);
  assert.ok(snapshot.events.every(e=>e.atMs>=start&&e.atMs<=performance.now()));
  other('frame.receive',42,1,1);
  assert.equal(snapshot.events[0].commandSeq,111);
  assert.doesNotThrow(()=>JSON.stringify(snapshot));
});

test('panel trace observes only completed writes and recognizes stamped and plain touches',async()=>{
  const ring=createFrameTrace(8);
  const sent=[],vm={connect:async()=>({readable:123,writable:{getWriter:()=>({write:b=>sent.push(b)})}})};
  const socket=await tracedPanel(vm,frameWriter(ring)).connect(27042);
  assert.equal(socket.readable,123);
  const w=socket.writable.getWriter();
  await w.write(inputPacket({hostPictures:false}));
  await w.write(inputPacket({phase:0,x:0.25,y:0.5}));
  await w.write(touchPacket({at:100,phase:2,x:0.5,y:0.5},{epoch:0,uncertainty:0},120));
  assert.deepEqual(sent.map(b=>b.byteLength),[20,20,40]);
  assert.deepEqual(frameSnapshot(ring).events.map(e=>e.phase),[0,2]);
});

test('Metal wait add, signal, timeout and OffscreenCanvas scanout keep guest behavior intact',async()=>{
  const ring=createFrameTrace(20),write=frameWriter(ring);
  const gpu={queue:{submit:commands=>commands.length}},frames=[];
  const device=new VirtualMetal(gpu,readFileSync(new URL('../virtual-metal/device.igdv',import.meta.url)),()=>{});
  device.profile={submissions:0,encodeMs:0,uploadMs:0,commandMs:0,waitMs:0};
  traceMetal(device,write);
  assert.equal(gpu.queue.submit([42]),1);
  Object.assign(device.profile,{submissions:1,encodeMs:1.5,uploadMs:2,commandMs:4,waitMs:0.5});
  device.frameTrace.command(1,3);
  const display=device.display=new MetalDisplay(1,1,f=>frames.push(f));
  display.offscreen={};
  display.drawOffscreen=()=>{};
  const stats=observeScanout(display,write);
  const staged=new Map([[89,{slot:{tex:{},bind:{}},w:1,h:1}]]);
  display.commitGpu(staged,staged);
  const event={value:3n};
  device.ports.set(4,event);
  const wake=[],link={wake:slot=>wake.push(slot)};
  const packet=(op,...args)=>{
    const bytes=new Uint8Array(176),v=new DataView(bytes.buffer);
    v.setUint32(0,0x4b4c4749,true);v.setUint32(4,op,true);v.setUint32(28,args.length,true);
    args.forEach((value,i)=>v.setBigUint64(48+i*8,BigInt(value),true));
    return bytes;
  };
  assert.equal(await device.packet(link,1,packet(11,89,0,0,4,7,500,0,0)),null);
  event.value=8n;
  await device.poll(link);
  assert.equal(frames[0].directGpu,true);
  assert.equal(display.present(89),false);
  assert.equal(await device.packet(link,2,packet(9,4,9,500)),null);
  device.displayWaits.get(2).until=0;
  await device.poll(link);
  assert.deepEqual(wake,[1,2]);
  assert.deepEqual([stats.hardware,stats.unstaged],[1,1]);
  const {events}=frameSnapshot(ring);
  assert.ok(events[0].submitMs>=0);
  assert.deepEqual([events[1].encodeMs,events[1].uploadMs,events[1].commandMs],[1.5,2,4]);
  assert.deepEqual(events.filter(e=>e.kind==='displayWait.add').map(e=>[e.surface,e.requested,e.actual]),[[89,7,3],[0,9,8]]);
  assert.deepEqual(events.filter(e=>e.kind==='displayWait.complete').map(e=>[e.outcome,e.actual]),[['signal',8],['timeout',8]]);
  assert.deepEqual(events.filter(e=>e.kind.startsWith('scanout.')).map(e=>e.kind),[
    'scanout.stage','scanout.present','scanout.hardware','scanout.present','scanout.unstaged']);
});

test('JIT trace observes real async channel installs, stale generations and secondary batches',async t=>{
  const modules=await import('./modules.mjs');
  const ring=createFrameTrace(24),Channel=globalThis.MessageChannel;
  const oldWorker=globalThis.Worker;
  let compiler,initCompiler;
  runInNewContext(compilerTraceListener(),{self:{addEventListener:(_,fn)=>{initCompiler=fn;}},performance});
  globalThis.Worker=class {
    postMessage(data){
      if(data.t!=='init')return;
      compiler=data.port;
      compiler.onmessage=()=>{};
      initCompiler({data});
    }
    terminate(){compiler.close();}
  };
  t.after(()=>{
    compiler?.close();
    if(oldWorker===undefined)delete globalThis.Worker;else globalThis.Worker=oldWorker;
  });
  const setup=[1024,false,false,false,{asyncJit:true,asyncMinBytes:0}];
  traceMainJit(modules.beginModules,setup,()=>modules.shared,ring,frameWriter(ring));
  assert.equal(globalThis.MessageChannel,Channel);
  assert.equal((await once(compiler,'message'))[0].t,'frame-trace');
  const {promise,resolve}=Promise.withResolvers();
  modules.attachAsyncInstaller((slot,gen)=>{resolve();return slot===3&&gen===4;});
  const message=once(compiler,'message');
  const bytes=Uint8Array.of(0,97,115,109,1,0,0,0);
  assert.equal(modules.compileOrDefer(bytes,false,3,4),null);
  const [job]=await message;
  compiler.postMessage({...job,t:'compiled',module:new WebAssembly.Module(job.bytes)});
  await promise;
  const state={...modules.shared,frameTrace:ring};
  let onInit;
  runInNewContext(secondaryTraceListener(),{self:{addEventListener:(_,fn)=>{onInit=fn;}},performance});
  const counter=new Uint32Array(state.buffer,4*(2*20+14),1);
  const port={postMessage(){},onmessage:({data})=>{if(data.t==='compiled-super')counter[0]++;}};
  onInit({data:{modules:state,cpu:2,jitAsyncPorts:[port]}});
  port.postMessage({t:'compile',slot:6,gen:2,bytes});
  port.onmessage({data:{t:'compiled',slot:6,gen:2}});
  port.onmessage({data:{t:'compiled-super',items:[{slot:7,gen:2},{slot:8,gen:1}]}});
  const {events}=frameSnapshot(ring);
  assert.deepEqual(events.filter(e=>e.kind==='jit.request').map(e=>[e.cpu,e.slot,e.gen]),[[0,3,4],[2,6,2]]);
  assert.deepEqual(events.slice(0,4).map(e=>e.kind),['jit.request','jit.ready','jit.receive','jit.install']);
  assert.equal(events.filter(e=>e.kind==='jit.receive').length,3);
  assert.deepEqual(events.filter(e=>e.kind==='jit.install').map(e=>[e.cpu,e.batchSize,e.installed]),[[0,1,1],[2,1,0],[2,2,1]]);
});

test('trace-only lab origin serves listeners without modifying the input bundle or enabling the relay',async t=>{
  const bundle=new Map([['','Lab'],['ui.js',Buffer.from('ui();')],['web-cpu-entry.js',Buffer.from('cpu();')],
    ['jit-worker.js',Buffer.from('jit();')]]);
  const site=await tracedLabSite(bundle);
  t.after(()=>site.close());
  assert.equal(site.server.listenerCount('upgrade'),0);
  assert.equal(await (await fetch(site.url)).text(),'Lab');
  assert.match(await (await fetch(site.url+'ui.js')).text(),/window\.LAB_FRAME_TRACE='1'/);
  assert.equal(await (await fetch(site.url+'web-cpu-entry.js')).text(),'cpu();'+secondaryTraceListener());
  assert.equal(await (await fetch(site.url+'jit-worker.js')).text(),'jit();'+compilerTraceListener());
  assert.equal(bundle.get('jit-worker.js').toString(),'jit();');
});

function relayDir(t){
  const dir=mkdtempSync(join(tmpdir(),'tabphone-relay-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for(const name of assets)writeFileSync(join(dir,name),name);
  return dir;
}

test('relay reuses an OPFS origin while rotating capabilities and preserving isolation',async t=>{
  const dir=relayDir(t),previous=process.env.TABPHONE_PORT;
  delete process.env.TABPHONE_PORT;
  t.after(()=>{if(previous===undefined)delete process.env.TABPHONE_PORT;else process.env.TABPHONE_PORT=previous;});
  const first=await privateSite(dir);
  const url=new URL(first.url);
  const closed=once(first.server,'close');
  first.close();
  await closed;
  assert.equal(url.hostname,'127.0.0.1');
  assert.match(url.pathname,/^\/[0-9a-f]{48}\/$/);
  assert.ok(+url.port>=41926&&+url.port<41958);
  const second=await privateSite(dir);
  t.after(()=>second.close());
  assert.equal(new URL(second.url).origin,url.origin);
  assert.notEqual(second.url,first.url);
  const page=await fetch(second.url);
  assert.equal(await page.text(),'index.html');
  assert.equal(page.headers.get('cross-origin-opener-policy'),'same-origin');
  assert.equal(page.headers.get('cross-origin-embedder-policy'),'require-corp');
  assert.equal(page.headers.get('cross-origin-resource-policy'),'same-origin');
  assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  for(const path of [first.url,url.origin+'/',second.url+'anything',second.url+'ui.js?x'])
    assert.equal((await fetch(path)).status,404);
  process.env.TABPHONE_PORT=url.port;
  const collision=await privateSite(dir);
  t.after(()=>collision.close());
  assert.equal(+new URL(collision.url).port,+url.port+1);
  assert.equal(collision.server.listenerCount('error'),0);
  process.env.TABPHONE_PORT='invalid';
  await assert.rejects(privateSite(dir),/TABPHONE_PORT/);
  const ephemeral=await privateSite(dir,{port:0});
  t.after(()=>ephemeral.close());
  assert.ok(ephemeral.server.address().port>0);
});

test('relay tries exactly 32 occupied ports, then an ephemeral port',async t=>{
  const dir=relayDir(t),listen=Server.prototype.listen,seen=[];
  t.mock.method(Server.prototype,'listen',function(port,host){
    seen.push(port);
    assert.equal(host,'127.0.0.1');
    if(!port)return listen.call(this,port,host);
    queueMicrotask(()=>this.emit('error',Object.assign(Error('occupied'),{code:'EADDRINUSE'})));
    return this;
  });
  const site=await privateSite(dir,{port:25000});
  t.after(()=>site.close());
  assert.deepEqual(seen,[...Array.from({length:32},(_,i)=>25000+i),0]);
  assert.equal(site.server.listenerCount('error'),0);
});
