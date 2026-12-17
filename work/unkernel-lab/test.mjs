// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {check} from './validate.mjs';
import {median,summary} from './client.mjs';
import {serve} from './server.mjs';

test('reject failed or incomplete iOS commands',()=>{
  assert.throws(()=>check('df','',0));
  assert.throws(()=>check('foundation','done',0));
  assert.throws(()=>check('vm_stat','Mach Virtual Memory Statistics: (page size of 16384 bytes)',1));
  assert.throws(()=>check('p0probe','reserve 8..64 GiB: ok',0));
});
test('Metal requires distinct readbacks and completed WebGPU draws',()=>{
  const text=['blit','compute','signal before wait','wake blur','shared event handle',
    'framebuffer fetch','outline coordinates','alpha thresholds','IOSurface and shared events',
    'QuartzCore glass'].map(s=>'Metal: '+s+' verified');
  for(let i=0;i<18;i++)text.push('Metal: IOSurface '+(0xff000000+i).toString(16));
  const events=Array(28).fill('WebGPU completed 4 Metal ops, 1 shared write');
  for(const name of ['background_r','background_minimal','background_cr','background_c',
    'background_e','background_re','background_ce','background_all','foreground']){
    for(const suffix of ['lpf','lph']) events.push('QuartzCore glass executed: glass_'+name+'_'+suffix);
  }
  const out=text.join('\n');
  assert.equal(check('metal',out,0,events).glass.length,18);
  assert.throws(()=>check('metal',out,132,events));
  assert.throws(()=>check('metal',out.replace('ff000001','ff000000'),0,events));
  assert.throws(()=>check('metal',out,0,events.slice(1)));
  assert.throws(()=>check('metal',out,0,events.slice(0,-1)));
  assert.throws(()=>check('metal',out,0,[...events,'Pipeline rejected']));
});
test('median and missing measurements',()=>{
  assert.equal(median([3,5,1,7]),4);
  assert.equal(median([7,300,1]),7);
  assert.throws(()=>median([]));
  assert.throws(()=>median([NaN]));
});
test('warm medians exclude the first command on each fresh guest',()=>{
  const samples=[['shell',1],['foundation',2],['metal',3],
    ['df',900],['df',20],['df',7],['df',8],
    ['vm_stat',800],['vm_stat',10],['vm_stat',4],['vm_stat',2]].map(([label,ms])=>({label,ms}));
  assert.deepEqual(summary({samples}),{shell:1,foundation:2,metal:3,first:900,df:8,vm:4});
});
test('server exposes only the isolated static browser assets',async()=>{
  const {server,url}=await serve();
  try{
    const page=await fetch(url);
    assert.equal(page.status,200);
    assert.equal(page.headers.get('cross-origin-opener-policy'),'same-origin');
    assert.equal(page.headers.get('cross-origin-embedder-policy'),'require-corp');
    assert.match(page.headers.get('content-security-policy'),/connect-src 'self'/);
    await page.body.cancel();
    for(const pathname of ['/','../inputs/data.img','Image','data.img','rootfs.img','ikernel?query']){
      const r=await fetch(new URL(pathname,url));
      assert.equal(r.status,404);
    }
    assert.equal((await fetch(url+'ikernel',{method:'POST'})).status,404);
  }finally{server.close();}
});

test('tune only the four JIT immediates on the pinned UP and SMP kernels',async()=>{
  const {readFileSync}=await import('node:fs');
  const {tuneKernel,stockBudget}=await import('./jit-tuning.mjs');
  const {smpKernelFromBundle}=await import('./vendor/js/core/kpatch.ts');
  const bundle=new Uint8Array(readFileSync(new URL('./android.wasm',import.meta.url)));
  assert.equal(await tuneKernel(bundle,true,stockBudget),bundle);
  for(const smp of [false,true]){
    const original=smp?await smpKernelFromBundle(bundle):bundle;
    for(const budget of [32768,65536,262144]){
      const tuned=await tuneKernel(bundle,smp,budget);
      assert.equal(tuned.length,original.length);
      assert.ok(WebAssembly.validate(tuned));
      let changes=0;
      for(let i=0;i<original.length;i++)if(original[i]!==tuned[i]){
        assert.equal(original[i],8);
        assert.equal(tuned[i],budget>>14);
        changes++;
      }
      assert.equal(changes,4);
      if(smp)assert.equal(await smpKernelFromBundle(tuned),undefined);
    }
  }
  await assert.rejects(tuneKernel(bundle,false,0),/budget/);
  bundle[7]^=1;
  await assert.rejects(tuneKernel(bundle,true,32768),/Unexpected/);
});

test('vsock serializes taps and collapses backlogged moves without losing gesture edges',async()=>{
  const {inputStream}=await import('./input.mjs');
  const sent=[],gaps=[];
  const push=inputStream(e=>sent.push(e),s=>gaps.push(s),assert.fail);
  push({phase:0});
  for(let i=0;i<500;i++)push({phase:1,x:i});
  push({phase:2});
  push({key:48});
  push({swipe:true});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent[0].phase,0);
  assert.equal(gaps[0],.016);
  const end=sent.findIndex(e=>e.phase===2);
  assert.ok(end>=2&&end<=11);
  assert.equal(sent[end-1].x,499);
  assert.deepEqual(sent.slice(end+1,end+3).map(e=>[e.key,e.down]),[[48,true],[48,false]]);
  assert.equal(sent[end+3].phase,0);
  assert.equal(sent.length,end+17);
  assert.equal(sent.at(-1).phase,2);
  assert.deepEqual(gaps.slice(-13),Array(13).fill(.008));
});

test('keep a crash line when a long guest traceback displaces it',async()=>{
  const {Diagnostics,exitReason}=await import('./diagnostics.mjs');
  const log=new Diagnostics();
  log.append('ikernel: abort_with_pay');log.append('load (pid 71)\n');
  for(let i=0;i<1300;i++)log.append('frame '+'x'.repeat(1024)+'\n');
  assert.match(log.report(),/^Guest incidents\nikernel: abort_with_payload \(pid 71\)/);
  assert.ok(log.size<=1048576);
  assert.equal(exitReason('echo BOOTEXIT=$?\n'),undefined);
  assert.equal(exitReason('BOOTEXIT=1'),undefined);
  assert.equal(exitReason('BOOTEXIT=134\r\n'),'BOOTEXIT=134');
  assert.match(exitReason('backboardd: Metal failed to build render pipeline'),/pipeline/);
  assert.equal(exitReason('pipeline rejected'),undefined);
});

test('a guest app crash stays in the incident report without stopping iOS',async()=>{
  const {Diagnostics,exitReason}=await import('./diagnostics.mjs');
  const log=new Diagnostics();
  const fault='ikernel: guest fault (/var/containers/Example.app/Example pid 83): signal 11 code 1 pc 0x100004004 fault 0';
  const end='ikernel: guest process ends on signal 11';
  const brk='ikernel: guest breakpoint (brk) (Example pid 84): signal 5';
  log.append(fault.slice(0,17));
  log.append(fault.slice(17)+'\r\n'+end+'\r\n'+brk+'\n');
  for(let i=0;i<1300;i++)log.append('[GPU] '+'.'.repeat(1024)+'\n');
  assert.deepEqual(log.incidents,[fault,end,brk]);
  assert.equal(exitReason(log.report()),undefined);
  assert.ok(!log.chunks.join('').includes(fault));
});

test('one worker can reuse an identical module while tracking cross-CPU matches',async()=>{
  const api=await import('./modules.mjs');
  const bytes=Uint8Array.of(0,97,115,109,1,0,0,0);
  api.beginModules(1024);
  const a=api.compile(bytes);
  const b=api.compile(bytes.slice());
  assert.equal(a,b);
  assert.equal(api.moduleStats(2).hits,1);
  assert.throws(()=>api.compile(new Uint8Array(8)));
  const other=await import('./modules.mjs?second');
  other.monitor(api.shared,1);
  const c=other.compile(bytes);
  assert.notEqual(c,a);
  assert.equal(api.moduleStats(2).otherWorkerEstimate,1);
  assert.equal(api.moduleStats(2).hits,1);
});

test('checkpoint disks keep identity across a read, reject stale writes',async()=>{
  const {block}=await import('./disks.mjs');
  const disks={transfer(){}};
  const d=block(disks,2,8192);
  const a=d.snapshotSeal().state;
  d.read(0,[new Uint8Array(512)]);
  assert.deepEqual(d.snapshotState(),a);
  d.write(0,[new Uint8Array(512)]);
  const b=d.snapshotSeal().state;
  assert.notEqual(b.gen,a.gen);
  assert.notEqual(block(disks,2,8192).snapshotState().identity,a.identity);
});

test('busy Metal device cannot stop a live guest',async()=>{
  const {checkpoint}=await import('./checkpoint.mjs');
  const vm={snapshot:()=>{throw Error('unexpected snapshot');}};
  await assert.rejects(checkpoint(vm,{link:{active:true}}),/Metal is busy/);
  await assert.rejects(checkpoint(vm,{link:{answer:{}}}),/Metal is busy/);
});
test('kwblk waits on an empty Metal reply without delaying normal disk reads',async()=>{
  const {waitForReply}=await import('./mailbox.mjs');
  const link={head:[0],controller:{},active:true,post(code){this.head[0]=code;this.replyReady?.();}};
  const disk={read(at,[target]){target[0]=link.head[0];}};
  waitForReply(disk,link);
  const data=new Uint8Array([33]);
  const pending=disk.read(8<<20,[data]);
  assert.ok(pending instanceof Promise);
  assert.equal(data[0],33);
  link.post(9);
  await pending;
  assert.equal(data[0],9);
  assert.equal(disk.read(8<<20,[data]),undefined);
  link.head[0]=0;
  assert.equal(disk.read(0,[data]),undefined);
  link.active=false;
  assert.equal(disk.read(8<<20,[data]),undefined);
});

test('read-ahead respects overlays, final short chunks and the cache bound',async()=>{
  const {LocalDisks}=await import('../Vetro/web/node/page-disk.mjs');
  const {readAhead}=await import('./disks.mjs');
  const chunk=128*1024;
  const bytes=new Uint8Array(chunk*13+4096);
  for(let i=0;i<bytes.length;i++)bytes[i]=Math.floor(i/chunk)+i%53;
  let calls=0;
  const disks=new LocalDisks([null,null,{size:bytes.length,slice:(a,b)=>bytes.slice(a,b)}],x=>{calls++;return x;},8);
  const stats={};
  readAhead(disks,stats);
  disks.transfer(2,chunk*3+9,new Uint8Array([99,98]),true);
  const expected=bytes.slice();expected.set([99,98],chunk*3+9);
  const got=new Uint8Array(bytes.length);
  disks.transfer(2,0,got,false);
  assert.deepEqual(got,expected);
  assert.ok(calls<10&&stats.prefetched>0&&disks.cache.size<=8);
  assert.deepEqual(got.slice(-4096),bytes.slice(-4096));
  assert.notEqual(bytes[chunk*3+9],99);
});

test('readback pool accepts only exact unmapped buffers with bounded retention',async()=>{
  const {Readbacks}=await import('./readbacks.mjs');
  const profile={},pool=new Readbacks(profile);
  const buffer=(size,mapState='unmapped')=>({size,mapState,destroy(){this.dead=true;}});
  const first=buffer(16<<20),second=buffer(16<<20),busy=buffer(1024,'pending');
  pool.release(first);pool.release(second);pool.release(busy);
  assert.ok(busy.dead);
  assert.equal(pool.take(8<<20),undefined);
  assert.equal(pool.take(16<<20),first);
  assert.equal(profile.recycledBytes,16<<20);
  pool.release(first);pool.release(buffer(24<<20));
  assert.ok(second.dead);
  for(let i=0;i<32;i++)pool.release(buffer(512));
  assert.ok(pool.free.length<=8&&pool.bytes<=48<<20);
});

test('private CPU ports deliver a reusable module without sharing guest instances',async()=>{
  const main=await import('./modules.mjs?primary'),a=await import('./modules.mjs?cpu1'),b=await import('./modules.mjs?cpu2');
  const bytes=Uint8Array.of(0,97,115,109,1,0,0,0);
  main.beginModules(1024,true);
  const ports=[];
  for(const [id,worker] of [[1,a],[2,b]]){
    main.initWorker({postMessage(init){
      ports.push(init.jitPort);
      worker.monitor(init.modules,init.cpu,init.jitPort);
    }},{cpu:id});
  }
  try{
    a.compile(bytes);b.compile(bytes);
    for(let i=0;i<100&&!main.moduleStats(3).received;i++)await new Promise(r=>setTimeout(r,5));
    const received=main.compile(bytes);
    assert.ok(received instanceof WebAssembly.Module);
    assert.equal(main.moduleStats(3).remoteHits,1);
    assert.equal(main.moduleStats(3).cloneFailures,0);
  }finally{for(const port of ports)port.close();}
});

test('telemetry distinguishes a pending Metal event from an idle display',async()=>{
  const {queueStats}=await import('./diagnostics.mjs');
  const event={value:1n};
  const client={queues:new Map([[1,{pending:[{wait:{event,value:3n}},{}]}]]),waiting:new Set([1])};
  const gpu={clients:new Map([[1,client]]),link:{active:true,answer:{code:9},serial:12},displayWaits:new Map()};
  assert.deepEqual(queueStats(gpu),{serial:12,active:true,op:9,clients:1,queues:1,buffers:2,
    fences:1,waiters:1,displayWaits:0,staged:0});
  event.value=3n;
  assert.equal(queueStats(gpu).fences,0);
});

test('frame windows are half-open and keep real idle gaps',async()=>{
  const {cadence,fiveSeconds,summarize}=await import('./report.mjs');
  assert.deepEqual(cadence([0,500,700,1000,4000]),{frames:5,peakInOneSecond:3,medianGapMs:400});
  assert.equal(cadence([]).peakInOneSecond,0);
  assert.throws(()=>cadence([300,200]));
  assert.equal(fiveSeconds([100,4900]),null);
  assert.deepEqual(fiveSeconds([0,6000,7000,8000,11000]),{startMs:6000,updates:3,perSecond:.6,largestGapMs:3000});
  const report=summarize({framesMs:[100,200],warmSettings1Ms:800,warmSettings2Ms:400,returnMs:500,clockHome1Ms:200});
  assert.equal(report.warmSettings.medianMs,600);
  assert.equal(report.swipeHome.medianMs,350);
});

test('row reads stay inside the grant and restore just the omitted bytes',async()=>{
  const {collectPadding}=await import('./rows.mjs');
  const {MetalLink}=await import('../app/guest-metal.mjs');
  const link=new MetalLink({},()=>{});
  link.slot=1;
  const checks=[];
  const client={id:3,link,validate:(a,n)=>checks.push([a,n])};
  const r={buffer:{at:1024,size:32},offset:4,row:8,pitch:10,height:3};
  const pending=collectPadding(client,r);
  const header=new Uint8Array(512),words=new Uint32Array(header.buffer);
  link.access(0,header,false);
  assert.deepEqual([...words.slice(0,8)],[10,16,3,4,1036,2,10,2]);
  assert.deepEqual(checks,[[1028,28]]);
  words.set([10,4,1,0]);
  header.set([1,2,3,4],16);
  link.access(0,header,true);
  const restore=await pending;
  const frame=new Uint8Array(28).fill(99);
  restore(frame);
  assert.deepEqual([...frame.entries()].filter(([,v])=>v!==99),[[8,1],[9,2],[18,3],[19,4]]);
  assert.throws(()=>restore(frame.subarray(1)),/raster/);
  for(const delta of [{height:4097},{pitch:7},{offset:5},{height:1},{buffer:{at:(256<<20)-1,size:32}}])
    await assert.rejects(collectPadding(client,{...r,...delta}),/range/);
  await assert.rejects(collectPadding({...client,validate(){throw Error('grant');}},r),/grant/);
  assert.equal(link.answer,null);
});

test('browser compatibility checks use capabilities on either CPU architecture',async()=>{
  const {platformIssue}=await import('./client.mjs');
  const env={isSecureContext:true,crossOriginIsolated:true,SharedArrayBuffer,
    navigator:{gpu:{}},WebAssembly:{Suspending:class{},promising(){}},Atomics:{waitAsync(){}}};
  assert.equal(platformIssue(true,env),'');
  assert.match(platformIssue(true,{...env,isSecureContext:false}),/HTTPS/);
  assert.match(platformIssue(true,{...env,crossOriginIsolated:false}),/COOP/);
  assert.match(platformIssue(false,{...env,navigator:{}}),/WebGPU/);
  assert.match(platformIssue(true,{...env,Atomics:{}}),/waitAsync/);
  assert.equal(platformIssue(false,{...env,Atomics:{}}),'');
  assert.match(platformIssue(true,{...env,WebAssembly:{}}),/JSPI/);
  assert.equal(platformIssue(false,{...env,WebAssembly:{}},'vetro'),'');
});

test('word lookups verify all bytes across view offsets, lengths and mutable callers',async()=>{
  const api=await import('./modules.mjs?words');
  api.beginModules(1024,false,true);
  for(let n=1;n<=4;n++){
    // Valid custom section with one to four bytes of data, including
    // both whole words and final partial words at a nonzero offset.
    const all=Uint8Array.of(42,0,97,115,109,1,0,0,0,0,n+1,0,...Array(n).fill(81));
    const input=all.subarray(1);
    const original=input.slice();
    const a=api.compile(input);
    input[input.length-1]^=1;
    assert.notEqual(api.compile(input),a);
    assert.equal(api.compile(original),a);
    assert.equal(api.compile(original.slice(),true),a);
    assert.deepEqual(new Uint8Array(WebAssembly.Module.customSections(a,'')[0]),new Uint8Array(n).fill(81));
  }
  assert.equal(api.moduleStats(1).hits,8);
});

test('toolbar swipes account for timer overshoot and reset between gestures',async()=>{
  const {inputStream}=await import('./input.mjs');
  const sent=[];
  let now=0;
  const push=inputStream(e=>{
    sent.push([e.phase,now]);
    now+=.001;
  },s=>{now+=s+.003;},assert.fail,()=>now);
  push({swipe:true});
  push({swipe:true});
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(push.idle());
  for(const start of [0,14]){
    assert.deepEqual(sent.slice(start,start+14).map(([p])=>p),[0,...Array(12).fill(1),2]);
    assert.ok(Math.abs(sent[start+13][1]-sent[start][1]-.107)<.00001);
  }
  assert.equal(sent.length,28);
});

test('gesture timeline pairs matching guest updates with canvas submissions',async()=>{
  const {analyze}=await import('./report-timeline.mjs');
  const trace={origin:1000,frames:[2,2,1,2].map((match,i)=>({
    match,received:1000+i*100,sent:998+i*100,done:1000.125+i*100,
    submissions:i,serial:4*i,encodeMs:i,waitMs:i,uploadMs:i,writebackMs:i
  })),actions:[{at:1020,control:'swipe',frame:1,packet:0},
    {at:1210,control:'screen',frame:3,packet:2}],
    input:[{began:1021,phase:0},{ended:1120,phase:2},{began:1211,phase:0},{ended:1220,phase:2}]};
  const r=analyze(trace,{framesMs:[1,101,201,301]});
  assert.equal(r.fromStopwatch.firstUpdateMs.median,80);
  assert.equal(r.fromStopwatch.firstMatchingUpdateMs.median,180);
  assert.equal(r.fromStopwatch.transactions.median,8);
  assert.equal(r.fromStopwatch.firstMatchingSubmitMs.median,181);
  assert.equal(r.fromStopwatch.largestSubmitGapMs.median,100);
  assert.equal(r.fromStopwatch.updatesPerSecond.median,11.05);
  assert.equal(r.fromStopwatch.releaseSentMs.median,100);
  assert.equal(r.toStopwatch.firstMatchingUpdateMs.median,90);
  assert.equal(r.pageToSubmitMs.median,1);
  assert.equal(r.workerToPageMs.median,2);
  assert.throws(()=>analyze(trace,{framesMs:[]}),/Missing canvas/);
  assert.throws(()=>analyze(trace,{framesMs:[1,101,199,301]}),/Mismatched/);
});

test('a worker clock mismatch leaves page-only gesture intervals intact',async()=>{
  const {analyze}=await import('./report-timeline.mjs');
  const trace={origin:1000,frames:[
    {match:2,sent:1000.25,received:1000,done:1000.125},
    {match:1,sent:1099,received:1100,done:1100.125}],
    actions:[{at:1020,control:'swipe',frame:1,packet:0}],
    input:[{began:1021,phase:0},{ended:1060,phase:2}]};
  const run=()=>analyze(trace,{framesMs:[1,101]});
  const result=run();
  assert.deepEqual(result.clockMismatch,{negativeFrames:1,negativeWrites:0,minimumFrameDeltaMs:-.25});
  assert.equal(result.workerToPageMs,null);
  assert.equal(result.fromStopwatch.firstWriteMs,null);
  assert.equal(result.transitions[0].releaseSentMs,null);
  assert.equal(result.fromStopwatch.firstMatchingSubmitMs.median,81);
  assert.equal(result.pageToSubmitMs.median,1);
  trace.frames[0].sent=999;
  trace.input[0].began=1019.75;
  assert.equal(run().clockMismatch.negativeWrites,1);
  assert.equal(run().workerToPageMs,null);
  assert.throws(()=>analyze(trace,{framesMs:[1,99.99]}),/Mismatched/);
});

test('mailbox timer counts completed transfers only and preserves result identity',async()=>{
  const {traceTransfers}=await import('./mailbox.mjs');
  let ms=0,resolve;
  const request=new Promise(r=>resolve=r);
  const profile={};
  const link={controller:{profile},post(code){assert.equal(this,link);return code===1?undefined:request;}};
  traceTransfers(link,()=>ms);
  assert.equal(link.post(1,new Uint8Array(8)),undefined);
  assert.equal(link.post(2,1048576),request);
  assert.equal(profile.transfers.readLarge.count,0);
  ms=2.75;
  resolve(8);
  assert.equal(await request,8);
  assert.deepEqual(profile.transfers,{readLarge:{count:1,ms:2.75,maxMs:2.75}});
});

test('process sampling handles time boundaries, idle CPUs and absent ticks',async()=>{
  const {sampleWindow}=await import('./report-activity.mjs');
  const bins=[{started:0,at:50,counts:{SpringBoard:{compiled:8,decoded:6},idle:{idle:2}}},
    {started:50,at:100,counts:{SpringBoard:{kernel:2},backboardd:{decoded:1}}}];
  const r=sampleWindow(bins,25,100);
  assert.equal(r.active,17);
  assert.equal(r.ticks,19);
  assert.equal(r.byProcess.SpringBoard.total,16);
  assert.equal(r.tiers.decoded,7);
  assert.equal(sampleWindow(bins,0,25),null);
  assert.equal(sampleWindow(bins,25,75).active,14);
});

test('activity summary derives each CPU share from the configured worker count',async()=>{
  const {activitySummary}=await import('./report-activity.mjs');
  const r={ms:500,ticks:40,active:20,tiers:{kernel:5,compiled:12,decoded:3},
    byProcess:{SpringBoard:{total:10}},jit:{compiled:10,compileMs:18}};
  const result=activitySummary({actions:[{at:50}]},{systemCPUs:4},
    [{started:0,at:50,counts:{idle:{idle:20}}}],[{from:'home',to:'stopwatch',complete:r,pause:null}]);
  assert.equal(result.beforeFirstInput.activeCPUs,0);
  assert.equal(result.warm.complete.activeCPUs,2);
  assert.equal(result.warm.complete.homeCPUs,1);
  assert.equal(result.warm.complete.userCompiledPct,80);
  assert.equal(result.warm.complete.kernelPct,25);
  assert.equal(result.warm.pause,null);
});

test('parallel file reads share immutable bytes, preserve write order and tolerate eviction',async()=>{
  const {parallelReads,block}=await import('./disks.mjs');
  const {LocalDisks}=await import('../Vetro/web/node/page-disk.mjs');
  const chunk=128*1024;
  const bytes=Uint8Array.from({length:chunk*8+4096},(_,i)=>i%233);
  const file=new Blob([bytes]);
  const disks=new LocalDisks([null,null,file],()=>{throw Error('Unexpected synchronous miss');},1);
  const device=block(disks,2,bytes.length),stats={};
  parallelReads(device,disks,2,stats);
  const views=[new Uint8Array(20),new Uint8Array(chunk*2)];
  const other=new Uint8Array(100);
  const a=device.read(chunk-5,views),b=device.read(chunk+8,[other]);
  const edit=new Uint8Array(4096).fill(255);
  device.write(chunk,[edit]);
  const current=new Uint8Array(4096);
  assert.equal(device.read(chunk,[current]),undefined);
  assert.deepEqual(current,edit);
  await Promise.all([a,b]);
  assert.deepEqual(views[0],bytes.slice(chunk-5,chunk+15));
  assert.deepEqual(views[1],bytes.slice(chunk+15,chunk*3+15));
  assert.deepEqual(other,bytes.slice(chunk+8,chunk+108));
  const tail=new Uint8Array(4100);
  await device.read(bytes.length-tail.length,[tail]);
  assert.deepEqual(tail,bytes.slice(-tail.length));
  assert.ok(stats.joined>=1&&stats.parallelPrefetch>=1&&stats.concurrentMax>=2);
  assert.ok(disks.cache.size<=1);
  assert.throws(()=>device.read(-1,[tail]),/range/);
  assert.throws(()=>device.read(bytes.length,[tail]),/range/);
  assert.throws(()=>parallelReads(device,disks,0,stats),/file-backed/);
});

test('failed file reads cannot alter the destination and are retryable',async()=>{
  const {parallelReads,block}=await import('./disks.mjs');
  const {LocalDisks}=await import('../Vetro/web/node/page-disk.mjs');
  const chunk=128*1024;
  let short=true;
  const file={size:2*chunk,slice:(start,end)=>({arrayBuffer:async()=>
    new Uint8Array(end-start-(short&&start===0?1:0)).fill(12).buffer})};
  const disks=new LocalDisks([null,file]);
  const device=block(disks,1,file.size);
  parallelReads(device,disks,1,{},false);
  const target=new Uint8Array(10).fill(9);
  await assert.rejects(device.read(chunk-3,[target]),/Short local/);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(target,new Uint8Array(10).fill(9));
  short=false;
  await device.read(chunk-3,[target]);
  assert.deepEqual(target,new Uint8Array(10).fill(12));
});

import {cpuCounters} from './kw-counters.mjs';
test('kwemu counters sum ready CPUs and exclude the instruction table',()=>{
  const words=new Array(1269).fill(0);
  words[203]=400;words[204]=10;words[11+89]=12;words[205+88]=7;
  words[397+10]=41;words[397+15]=32;words[437+59+2]=32;words[205+115+19]=63;
  words[501]=123456;
  words.splice(205+137,6,50,5,1,86,20,3);
  const cpu={words,icount:1001};
  assert.equal(cpuCounters({kwemuCpus:[undefined]}),undefined);
  const c=cpuCounters({kwemuCpus:[cpu,undefined,cpu]});
  assert.equal(c.cpus,2);
  assert.equal(c.retired,2002);
  assert.equal(c.compiledInsns,800);
  assert.equal(c.handbacks,20);
  assert.deepEqual(c.ops,{generic:24});
  assert.deepEqual(c.handedBack,{goto:14});
  assert.equal(c.freed.clock,64);
  assert.deepEqual(c.broadcast,{checks:100,overflow:10,missing:2,tags:172,marked:40,unknown:6});
  assert.equal(c.regions.frees,64);
  assert.equal(c.regions.compiles,82);
  assert.equal(c.countdown.at(-1),126);
  assert.ok(!JSON.stringify(c).includes('123456'));
  assert.throws(()=>cpuCounters({kwemuCpus:[{icount:1,words:[]}]}),/counter layout/);
});

import {windowCounters} from './report-kw.mjs';
test('CPU work only includes fully observed intervals on all CPUs',()=>{
  const rows=[0,1,2,3,4,5].map(i=>({at:200*i,cpu:{cpus:i?8:1,retired:i*100,
    compiledInsns:70*i,regions:{compiles:i*4},countdown:[i,i+2],ops:i>1?{add:i}:{} }}));
  const result=windowCounters(rows,0,855,8);
  assert.equal(result.elapsedMs,600);
  assert.equal(result.missedStartMs,200);
  assert.equal(result.missedEndMs,55);
  assert.equal(result.jitPercent,70);
  assert.equal(result.counts.regions.compiles,12);
  assert.deepEqual(result.counts.countdown,[3,3]);
  assert.equal(result.counts.ops.add,4);
  assert.equal(windowCounters(rows,0,355,8),null);
  rows[4].cpu.retired=0;
  assert.throws(()=>windowCounters(rows,0,855,8),/reset/);
});

import {visitorPage,visitorAssets} from './visitor.mjs';
test('the dedicated website contains a single boot path and a single kernel',async()=>{
  const {readFileSync}=await import('node:fs');
  const template=readFileSync(new URL('./index.html',import.meta.url),'utf8');
  const html=visitorPage(template);
  assert.match(html,/<body data-visitor>/);
  assert.doesNotMatch(html,/Vetro|value="compare"|value="workspace"|Image ·|three Carryseed files/);
  assert.match(html,/value="boot" selected/);
  assert.match(html,/value="0.3.1" selected/);
  assert.throws(()=>visitorPage(template.replace('Tabphone Lab','Different')),/Review visitor/);
  const names=['ikernel-system','kwbox','probe','astc','kit','record','compiler'];
  const all=Object.fromEntries([...names,'unkernel-system','unkernel','vetro','rootfs.img','ikernel-alt'].map(s=>[s,s]));
  assert.deepEqual(Object.keys(visitorAssets(all,true)),[...names,'unkernel-system']);
  assert.deepEqual(Object.keys(visitorAssets(all,false)),[...names,'unkernel']);
  delete all.kit;
  assert.throws(()=>visitorAssets(all,true),/Missing system asset kit/);
});

import {compress as summarizeHostProfile} from './host-profile.mjs';
test('worker samples preserve leaf counts while dropping addresses, URLs and stacks',()=>{
  const worker=(items,duration)=>({samples:new Array(items.reduce((n,[v])=>n+v,0)),startTime:2500,
    endTime:2500+duration*1000,
    nodes:items.map(([hitCount,functionName,url='wasm://wasm/abc123'])=>({hitCount,
      callFrame:{functionName,url,lineNumber:98765},children:[111]}))});
  const data=summarizeHostProfile([
    worker([[6,'kw_run'],[3,'wasm-function[0]'],[1,'kw_secondary_entry']],25),
    worker([[2,'user_mode_loop'],[4,'.La64.opexec.runOps'],[4,'readAsArrayBuffer',''],
      [2,'compile','http://localhost:9000/private'],[1,'veryPrivate','']],30)
  ]);
  assert.equal(data.workers,2);
  assert.equal(data.ms,55);
  assert.equal(data.samples,23);
  assert.equal(data.hits,data.samples);
  assert.equal(data.leaves['WASM execution loop'],8);
  assert.equal(data.leaves['WASM dynamic'],3);
  assert.equal(data.leaves['a64.opexec.runOps'],4);
  assert.equal(data.leaves.FileReaderSync,4);
  assert.equal(data.leaves['JS compile'],2);
  assert.doesNotMatch(JSON.stringify(data),/98765|veryPrivate|http|abc123|children/);
});

import {hostReport} from './report-host.mjs';
test('host summaries weight each sample once and reject partial worker sets',()=>{
  const entry=(label,total)=>({label,intervalUs:1500,main:{workers:1,hits:2},
    secondary:{workers:1,hits:total-2},all:{workers:2,hits:total,ms:20,leaves:{a:2,b:total-2}}});
  const rows=[entry('warmClock1',3),entry('warmClock2',7),entry('return',4),entry('settingsHome',8)];
  const opts={hostProfile:true,systemCPUs:2,inputsUnchanged:true,hashes:{}};
  const {groups}=hostReport(rows,opts);
  assert.deepEqual(groups.reopenClock.leaves[0],{name:'b',hits:6,percent:60});
  assert.equal(groups.stopwatchToHome.hits,4);
  assert.equal(groups.settingsToHome.hits,8);
  assert.throws(()=>hostReport([...rows,rows[0]],opts),/Inconsistent/);
  assert.throws(()=>hostReport(rows,{...opts,systemCPUs:3}),/Inconsistent/);
});

import {calibrate,stampSwipe,touchPacket} from './touch-clock.mjs';
test('touch clock intersects quantized Linux uptime intervals and rejects stalled samples',async()=>{
  let t=1000;
  const read=async()=>{t+=2;return 'LABUPTIME='+((Math.floor((t-1)/10)*10)/1000).toFixed(2)+'\r\n';};
  assert.deepEqual(await calibrate(read,()=>t),{epoch:2,uncertainty:4});
  assert.equal(await calibrate(async()=>{t+=80;return read();},()=>t),null);
  assert.equal(await calibrate(async()=>'LABUPTIME=\n',()=>t),null);
  let count=0;
  assert.equal(await calibrate(async()=>count++?'LABUPTIME=2.00\n':'LABUPTIME=1.00\n',()=>t),null);
});
test('IDTM preserves swipe spacing, clears stale time and never changes control packets',async()=>{
  const {inputPacket}=await import('../app/panel.mjs');
  const sync={epoch:900,uncertainty:5},events=[];
  stampSwipe(e=>events.push(e),1000);
  assert.equal(events.length,14);
  for(const [i,e] of events.entries()){
    const data=touchPacket(e,sync,1150);
    const v=new DataView(data.buffer);
    assert.equal(v.byteLength,40);
    assert.equal(v.getUint32(0,true),0x4d544449);
    assert.equal(v.getBigUint64(4,true),BigInt(100+i*8)*1000000n);
    assert.equal(v.getBigUint64(12,true),0n);
    assert.deepEqual(data.slice(20),inputPacket(e));
  }
  for(const invalid of [NaN,900,1300,undefined,905]){
    const data=touchPacket({...events[1],at:invalid},sync,1150);
    assert.equal(new DataView(data.buffer).getBigUint64(4,true),0n);
  }
  for(const control of [{key:48,down:true},{hostPictures:false}])
    assert.deepEqual(touchPacket(control,sync),inputPacket(control));
  assert.deepEqual(touchPacket(events[0],null),inputPacket(events[0]));
});

import {component} from './activity.mjs';
import {sampleComponents} from './report-libraries.mjs';
test('pause windows keep initial latency and the final idle interval',async()=>{
  const {largestPause}=await import('./report-libraries.mjs');
  assert.deepEqual(largestPause([90,170,180,185,240],100,200),[100,170]);
  assert.deepEqual(largestPause([90,110,180,195,210],100,200),[110,180]);
  assert.deepEqual(largestPause([125,135,220],100,200),[135,200]);
  assert.deepEqual(largestPause([],100,200),[100,200]);
  assert.throws(()=>largestPause([125,115],100,200),/order/);
});
test('stage attribution is limited to selected text ranges and counts every user sample once',()=>{
  const map={'.01':[[512,800,'drawing'],[900,960,'system']]};
  const key='/a/b/dyld_shared_cache_arm64e.01';
  assert.equal(component(map,key,511n),'other shared code');
  assert.equal(component(map,key,512n),'drawing');
  assert.equal(component(map,key,800n),'other shared code');
  assert.equal(component(map,key,959n),'system');
  assert.equal(component(map,key+'b',763n),'other');
  const bins=[{started:1,at:9,counts:{other:{kernel:5,decoded:2,compiled:8},idle:{idle:7}},
    components:{drawing:{total:6,compiled:4},other:{total:4,compiled:4}}}];
  const r=sampleComponents(bins,[[0,10],[4,6]]);
  assert.equal(r.user,10);
  assert.equal(r.components[0].percent,60);
  assert.throws(()=>sampleComponents([{...bins[0],components:{}}],[[0,10]]),/Missing/);
});

test('stamped swipes drain overdue samples without shifting the rest of the gesture',async()=>{
  const {inputStream}=await import('./input.mjs');
  const sent=[];
  let t=1000;
  let stall=true;
  const push=inputStream(e=>sent.push({phase:e.phase,at:e.at,sent:t}),secs=>{
    t+=Math.round(secs*1000);
    if(stall)t+=35;
    stall=false;
  },assert.fail,null,()=>t);
  stampSwipe(push,1000);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent.length,14);
  assert.deepEqual(sent.slice(1,7).map(e=>e.sent),[1043,1043,1043,1043,1043,1048]);
  assert.ok(sent.every(e=>e.sent>=e.at));
  assert.deepEqual(sent.at(-1),{phase:2,at:1104,sent:1104});
  push({phase:0,at:1104});push({phase:2,at:1105});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent.at(-1).sent,1120);
  assert.ok(push.idle());
});

test('post-launch cadence excludes a burst before a repeated unlock',async()=>{
  const {summarize}=await import('./report.mjs');
  const lock=Array.from({length:200},(_,i)=>10*i);
  const r=summarize({framesMs:[...lock,6100,9100,12000,15000],clockMs:101,
    inputMs:[{control:'swipe',frame:0,ms:0},{control:'swipe',frame:198,ms:1975},
      {control:'screen',frame:200,ms:6000}]});
  assert.equal(r.bestFiveSeconds.updates,200);
  assert.equal(r.afterClockTap.bestFiveSeconds.updates,2);
  assert.equal(r.afterClockTap.frames,4);
  assert.equal(r.afterClockTap.peakInOneSecond,1);
});

test('motion probe finds a shifted column in either channel order and rejects uninformative frames',async()=>{
  const {installIconTravel}=await import('./movement.mjs');
  const {runInNewContext}=await import('node:vm');
  const win={labTracking:false};
  runInNewContext('('+installIconTravel.toString()+')()',{window:win});
  const w=500,h=750,stride=2112,pixels=new Uint8Array(stride*h);
  const frame={pixels:pixels.buffer,w,h,stride};
  let state=703;
  for(let i=0;i<pixels.length;i++)pixels[i]=(state=Math.imul(1664525,state)+1013904223>>>0)>>>24;
  win.labIconTravel(frame,1);
  win.labTracking=true;
  assert.equal(win.labIconTravel(frame,1),0);
  for(const distance of [2,150,304,-40]){
    const out=new Uint8Array(stride*h);
    for(let i=0;i<out.length;i+=4){
      out[i]=pixels[i+distance*4+2];
      out[i+1]=pixels[i+distance*4+1];
      out[i+2]=pixels[i+distance*4];
    }
    const end=(h-1)*stride+4*w;
    assert.equal(win.labIconTravel({...frame,pixels:out.buffer.slice(0,end),format:'bgra8unorm'},0),distance*2);
    assert.equal(win.labIconTravel({...frame,pixels:out.buffer.slice(0,end-1),format:'bgra8unorm'},0),undefined);
    const tight=new Uint8Array(w*h*4);
    for(let j=0;j<h;j++)tight.set(out.subarray(j*stride,j*stride+w*4),j*w*4);
    assert.equal(win.labIconTravel({w,h,pixels:tight.buffer,format:'bgra8unorm'},0),distance*2);
  }
  pixels.fill(120);
  assert.equal(win.labIconTravel(frame,0),null);
  assert.equal(win.labIconTravel({...frame,h:h+1},1),undefined);
  win.labTracking=false;
  runInNewContext('('+installIconTravel.toString()+')()',{window:win});
  win.labIconTravel(frame,1);
  win.labTracking=true;
  assert.equal(win.labIconTravel(frame,1),null);
});

test('trajectory metrics exclude unknown samples and movements outside the contact',async()=>{
  const {trackTravel,afterRelease}=await import('./report-motion.mjs');
  const frames=[400,0,4,null,24,176,304,352,80,40,360,0].map(travel=>({travel}));
  const times=frames.map((_,i)=>i*100);
  assert.deepEqual(trackTravel(frames,times,{start:100,end:1100}),{
    pictures:10,found:9,steps:7,firstShiftMs:300,outward:2,returned:1,maxPermille:360,lastPermille:360});
  assert.throws(()=>trackTravel([{travel:642}],[120],{start:100,end:1100}),/displacement/);
  const released=[400,32,24,null,-24,-20,0,-80].map(travel=>({travel}));
  assert.deepEqual(afterRelease(released,[999,1000,1020,1100,1200,3300,4899,4900],1000),
    {pictures:6,found:5,lastLeftMs:20,lastRightMs:200,lastPermille:0});
  assert.equal(afterRelease(released,[999,1000,1020,1100,1200,3300,4899,4900],5000).lastPermille,null);
});

test('drag measurements exclude repeated frames, small changes and motion outside the icon rows',async()=>{
  const {installMovement,measureMotion}=await import('./movement.mjs');
  const {runInNewContext}=await import('node:vm');
  const win={labTracking:true};
  runInNewContext('('+installMovement.toString()+')()',{window:win,document:{addEventListener(){}}});
  const w=160,h=240,stride=768,pixels=new Uint8Array(stride*h);
  const sample=()=>win.labMotionSample({w,h,stride,pixels:pixels.buffer});
  assert.equal(sample(),false);
  pixels.fill(255,0,60*stride);pixels.fill(255,200*stride);
  assert.equal(sample(),false);
  pixels.fill(24,100*stride,130*stride);
  assert.equal(sample(),false);
  pixels.fill(33,100*stride,130*stride);
  assert.equal(sample(),true);
  assert.equal(sample(),false);
  const frames=[true,false,true,true,true].map(moved=>({match:0,moved}));
  const r=measureMotion({frames},{framesMs:[499,500,700,4000,8500],motion:{start:0,end:9000,moves:400}});
  assert.equal(r.changed,2);assert.equal(r.updates,3);
  assert.equal(r.largestGapMs,4500);
  assert.deepEqual(r.perSecond,[1,0,0,1,0,0,0,0]);
});

test('scanout instrumentation preserves single-use frames and guest fallback decisions',async()=>{
  const {observeScanout}=await import('./scanout.mjs');
  const {MetalDisplay}=await import('../app/metal-display.mjs');
  const shown=[];
  const display=new MetalDisplay(2,2,f=>shown.push(f));
  const stats=observeScanout(display),buffer={};
  const frame={buffer,message:{pixels:new ArrayBuffer(16)}};
  const staged=new Map([[7,frame]]);
  display.commit(staged,staged);
  assert.equal(display.present(7),true);
  assert.equal(display.present(7),false);
  assert.equal(display.present(8),false);
  display.commit(staged,staged);
  display.release(buffer);
  assert.equal(display.present(7),false);
  assert.equal(display.present(0),false);
  assert.deepEqual(stats,{presents:4,clears:1,staged:2,hardware:1,unstaged:3,sameSurface:1,
    panelFrames:0,removed:0,release:1,overwritten:0});
  assert.equal(shown.length,1);
});

test('motion sampling keeps original times and edges, including release and cancellation',async()=>{
  const {sampleMoves}=await import('./move-sampling.mjs');
  let time=0,timer,next;
  const sent=[];
  const raw=event=>sent.push(event);
  raw.idle=()=>true;
  const push=sampleMoves(raw,20,{now:()=>time,later:(f,n)=>{timer=f;next=time+n;return 0;},cancel:()=>{timer=null;}});
  push({phase:0,at:1});push({phase:1,at:3});
  for(time=2;time<40;time++)push({phase:1,at:time+5});
  assert.equal(sent.length,2);
  assert.equal(next,50);
  assert.equal(push.idle(),false);
  time=53;timer();
  assert.equal(sent.at(-1).at,44);
  assert.equal(push.idle(),true);
  time=60;push({phase:1,at:63});push({phase:2,at:66});
  assert.equal(timer,null);
  push({phase:0,at:68});push({phase:1,at:69});push({phase:1,at:71});push({phase:3,at:72});
  push({swipe:true,at:74});
  assert.deepEqual(sent.map(e=>e.at),[1,3,44,63,66,68,69,71,72,74]);
  assert.ok(push.idle());
  assert.throws(()=>sampleMoves(raw,25),/Unsupported/);
});

test('display feedback sends actual points, bounds silence and protects corners and contact edges',async()=>{
  const {frameMoves}=await import('./move-sampling.mjs');
  let time=0,timer,next;
  const sent=[];
  const raw=event=>sent.push(event);
  raw.idle=()=>true;
  const push=frameMoves(raw,{now:()=>time,later:(f,n)=>{timer=f;next=time+n;return 0;},cancel:()=>{timer=null;}});
  const move=(x,y=.2)=>push({phase:1,at:++time,x,y});
  push({phase:0,at:0});
  move(.1);move(.11);move(.12);
  assert.equal(next,81);
  assert.equal(push.idle(),false);
  time=10;push.frame();push.frame();
  assert.deepEqual(sent.map(e=>e.at),[0,1,3]);
  assert.equal(timer,null);
  move(.13);move(.14);move(.13);
  assert.deepEqual(sent.at(-1),{phase:1,at:12,x:.14,y:.2});
  assert.equal(next,93);
  time=93;timer();
  assert.equal(sent.at(-1).at,13);
  move(.13,.3);
  assert.equal(sent.at(-1).at,94);
  move(.13,.31);move(.15,.31);
  assert.equal(sent.at(-1).at,95);
  push({phase:3,at:97});push.frame();
  assert.ok(push.idle());
  assert.equal(timer,null);
  assert.deepEqual(sent.slice(-2).map(e=>[e.phase,e.at]),[[1,96],[3,97]]);
  push({swipe:true,at:98});push({key:7,at:99});
  assert.deepEqual(sent.slice(-2),[{swipe:true,at:98},{key:7,at:99}]);
});

test('switching from display feedback to normal delivery drains the last point before release',async()=>{
  const {compareMoves}=await import('./move-sampling.mjs');
  const sent=[],rates=[];
  const raw=e=>sent.push(e.at);
  raw.idle=()=>true;
  const push=compareMoves(raw,hz=>rates.push(hz),true);
  const move=(at,x)=>push({phase:1,at,x,y:.2});
  push({phase:0,at:0,trialHz:'display'});
  move(1,.1);move(2,.11);move(3,.12);push.frame();
  move(4,.13);move(5,.14);
  assert.throws(()=>push({phase:0,at:6,trialHz:0}),/pending/);
  push({phase:2,at:7});push.frame();
  push({phase:0,at:8,trialHz:0});move(9,.1);move(10,.11);push.frame();
  push({phase:2,at:11});
  assert.deepEqual(rates,['display',0]);
  assert.deepEqual(sent,[0,1,3,5,7,8,9,10,11]);
});

test('motion policy changes apply only to new contacts on a drained input stream',async()=>{
  const {compareMoves}=await import('./move-sampling.mjs');
  const sent=[],rates=[];
  let idle=true;
  const raw=e=>sent.push(e.at);
  raw.idle=()=>idle;
  const push=compareMoves(raw,hz=>rates.push(hz));
  push({at:0,phase:0,trialHz:15});
  push({at:1,phase:1,trialHz:30});
  push({at:2,phase:2});
  idle=false;
  assert.throws(()=>push({at:3,phase:0,trialHz:0}),/pending/);
  idle=true;
  push({at:4,phase:0,trialHz:0});
  push({at:5,phase:1});push({at:6,phase:1});push({at:7,phase:2});
  assert.deepEqual(sent,[0,1,2,4,5,6,7]);
  assert.deepEqual(rates,[15,0]);
});

test('display deltas use whole intervals inside the drag, aligned to the page clock',async()=>{
  const {measureMotion}=await import('./movement.mjs');
  const scanout=[499,501,699,8500].map((at,i)=>({at,presents:8*i,clears:0,staged:i,
    hardware:i,unstaged:7*i,sameSurface:6*i,panelFrames:0,removed:0,release:0,overwritten:0}));
  const input=[1499,1500,9499,9500].map(began=>({began,phase:1}));
  input.push({phase:2,began:1540});
  const r=measureMotion({frames:[],scanout,input,origin:1000},
    {framesMs:[],motion:{start:0,end:9000,moves:400}});
  assert.equal(r.writes,2);
  assert.equal(r.display.measuredMs,198);
  assert.equal(r.display.presents,8);
  assert.equal(r.display.sameSurface,6);
  assert.equal(r.display.hardware,1);
});

test('motion counters require two changed frames inside the window and include unchanged intermediate updates',async()=>{
  const {motionIntervals}=await import('./report-motion.mjs');
  const frames=[0,1,2,3,4,5].map(i=>({moved:i!==2,serial:i*3,submissions:i,encodeMs:i,
    uploadMs:i*2,waitMs:i*3,writebackMs:i*4}));
  const ms=[0,500,700,1100,1300,8500];
  const r=motionIntervals(frames,ms,500,8500);
  assert.equal(r.count,2);assert.equal(r.coveredMs,800);assert.equal(r.commandMs,30);
  assert.deepEqual(r.longest[0],{gapMs:600,updates:2,packets:6,submissions:2,
    commandMs:20,encodeMs:2,uploadMs:4,waitMs:6,writebackMs:8});
  frames[3].serial=0;
  assert.throws(()=>motionIntervals(frames,ms,500,8500),/decreasing/);
  assert.throws(()=>motionIntervals(frames,ms.slice(1),500,8500),/Missing/);
});

test('motion report groups paired trials and rejects partial sweeps',async()=>{
  const {reportMotion}=await import('./report-motion.mjs');
  const times={inputsUnchanged:true,clockDivisor:1,sweep:true,framesMs:[]};
  const trace={frames:[],input:[],origin:0};
  times.sweepRuns=[0,30,15,20,20,15,30,0].map((rate,i)=>{
    const start=i*16000;
    times.framesMs.push(start+900);
    trace.frames.push({moved:i<5,sent:start+899,received:start+900});
    trace.input.push({phase:1,began:start+700,ageMs:3});
    return {motion:{start,end:start+9000,moves:400},rate,afterDrag:{icons:true,wallpaper:i<7}};
  });
  const r=reportMotion(trace,times);
  assert.equal(r.groups[0].changesPerSecond,1/16);
  assert.equal(r.groups[0].returned,1);
  assert.equal(r.groups[3].changesPerSecond,2/16);
  assert.equal(r.runs[1].transferP95Ms,1);
  times.sweepRuns.pop();
  assert.throws(()=>reportMotion(trace,times),/Incomplete/);
});

import {bootMonitor,recoverBoot} from './startup-retry.mjs';
function earlyBoot(check){
  check({type:'sample',value:{label:'metal',detail:{readbacks:Array(18)}}});
  check({type:'boot'});
  check({type:'tty',value:'Early boot com'});
  check({type:'tty',value:'plete. Continuing system boot.'});
}
const stalledStats=(time,more={})=>({type:'stats',value:{time,read:1902,compiled:3887,
  relay:503,failed:0,posted:0,sent:0,updates:0,...more}});

test('startup recovery requires an unconnected display and three consecutive quiet samples',()=>{
  const check=bootMonitor();
  earlyBoot(check);
  assert.equal(check(stalledStats(17)),false);
  assert.equal(check(stalledStats(32,{compiled:3905})),false);
  assert.equal(check(stalledStats(47,{compiled:3911})),true);
  for(const event of [{type:'panel'},{type:'power'},{type:'frame'},{type:'saved'},
    {type:'tty',value:'ikernel: panel link on 127.0.0.1'},{type:'gpu',value:'pipeline rejected'},
    stalledStats(17,{posted:1}),stalledStats(17,{failed:1}),stalledStats(17,{updates:1})]){
    const observe=bootMonitor();
    earlyBoot(observe);
    observe(event);
    for(const time of [32,47,62,77,92])assert.equal(observe(stalledStats(time)),false);
  }
  for(const field of ['relay','compiled','read']){
    const observe=bootMonitor();
    earlyBoot(observe);
    for(const time of [17,32,47,62,77])assert.equal(observe(stalledStats(time,{[field]:time*100})),false);
  }
  const fresh=bootMonitor();
  for(const time of [17,32,47,62])assert.equal(fresh(stalledStats(time)),false);
});

test('retry waits until the first guest stops and never retries a second time or after Stop',async()=>{
  const stopped=new AbortController(),live=new AbortController(),events=[];
  const log=e=>{if(e.type==='retry')events.push(e.type);};
  const stall=async (check,index)=>{
    events.push('start'+index);
    try{
      earlyBoot(check);
      for(const time of [17,32,47])check(stalledStats(time));
    }finally{events.push('stop'+index);}
  };
  await assert.rejects(recoverBoot(stall,log,live.signal),/two cold starts/);
  assert.deepEqual(events,['start1','stop1','retry','start2','stop2']);
  events.length=0;
  assert.equal(await recoverBoot((send,i)=>i===1?stall(send,i):'visible',log,live.signal),'visible');
  assert.deepEqual(events,['start1','stop1','retry']);
  events.length=0;
  await assert.rejects(recoverBoot(stall,e=>{if(e.type==='retry')stopped.abort();},stopped.signal),/abort/i);
  assert.deepEqual(events,['start1','stop1']);
  await assert.rejects(recoverBoot(async()=>{throw Error('WebGPU lost');},log,live.signal),/WebGPU lost/);
});

test('first contact restores each CPU’s own feedback without changing the estimator',async()=>{
  const primary=await import('./modules.mjs?phasedPrimary');
  const secondary=await import('./modules.mjs?phasedSecondary');
  primary.beginModules(1024,false,false,true);
  secondary.monitor(structuredClone(primary.shared),1);
  assert.equal(secondary.phaseCost(1),2);
  assert.equal(primary.phaseCost(0),2);
  assert.equal(secondary.phaseCost(2),2);
  assert.equal(primary.firstContact(),true);
  assert.equal(secondary.firstContact(),false);
  assert.equal(secondary.phaseCost(1),1);
  assert.equal(primary.phaseCost(2),2);
  assert.equal(primary.phaseCost(0),0);
  assert.equal(primary.moduleStats(2).bootFeedback,3);
  assert.equal(primary.moduleStats(2).touchFeedback,3);
  primary.beginModules(1024);
  assert.equal(primary.firstContact(),false);
  assert.equal(primary.phaseCost(1),1);
  assert.equal(primary.moduleStats(1).bootFeedback,undefined);
});

import {pairClasses} from './kw-counters.mjs';
import {pairSummary} from './report-pairs.mjs';
test('pair counters keep entry rows separate and require the dedicated kernel marker',()=>{
  const words=new Array(1269).fill(0);
  const c={words,icount:200};
  const get=()=>cpuCounters({kwemuCpus:[c,c]},true);
  assert.equal(pairClasses.length,27);
  words[501+27*27+5]=50;
  words[501+27*5+19]=50;
  assert.throws(get,/marker/);
  words[1268]=2701;
  words[11+5]=50;
  words[11+pairClasses.length-1]=50;
  const counts=get();
  assert.equal(counts.pairs.length,756);
  const r=pairSummary([{counts,elapsedMs:100}]);
  assert.equal(r.entries,100);
  assert.equal(r.dispatches,200);
  assert.equal(r.absoluteDifference,0);
  assert.deepEqual(r.top[0],{first:'adds_i',second:'bcond',count:100,percentOfDispatches:50});
  assert.equal(cpuCounters({kwemuCpus:[c]}).pairs,undefined);
  counts.pairs[1]=100;
  assert.throws(()=>pairSummary([{counts}]),/disagree/);
  counts.pairs[1]=-1;
  assert.throws(()=>pairSummary([{counts}]),/Invalid/);
  assert.throws(()=>pairSummary([null]),/Missing/);
});

import {localityTracker} from './locality.mjs';
import {sampleLocality} from './report-locality.mjs';
test('block history distinguishes prior compiled samples on a different CPU from the current CPU',()=>{
  const {observe,take}=localityTracker();
  const block=98765432101n;
  const record=(cpu,kind,value=block)=>observe('SpringBoard',12345,12345,cpu,kind,value);
  record(0,'decoded');
  record(0,'decoded');
  record(0,'compiled');
  const a=take();
  record(1,'decoded');
  record(1,'compiled');
  record(1,'decoded');
  record(1,'decoded',0n);
  observe('unlisted-secret-task',12344,12344,1,'decoded',block);
  const b=take();
  assert.ok(!JSON.stringify([a,b]).match(/98765432101|12345|unlisted-secret-task/));
  const rows=[
    {started:10,at:20,counts:{SpringBoard:{decoded:2,compiled:1,idle:2}},locality:a},
    {started:20,at:30,counts:{SpringBoard:{decoded:3,compiled:1},other:{decoded:1}},locality:b}
  ];
  const first=sampleLocality(rows,[[10,25]]);
  assert.equal(first.all.samples,3);
  assert.equal(first.all.first,1);
  assert.equal(first.all.seenDecoded,1);
  const {groups,all}=sampleLocality(rows,[[10,30]]);
  assert.equal(all.samples,8);
  assert.equal(all.compiledElsewhere,1);
  assert.equal(all.compiledHere,1);
  assert.equal(all.cpuChanges,1);
  assert.equal(all.comparisons,6);
  assert.equal(groups['other leader'].first,1);
  assert.equal(all.noBlock,1);
  assert.throws(()=>sampleLocality(rows,[[11,29]]),/Empty/);
  rows[1].counts.other.decoded++;
  assert.throws(()=>sampleLocality(rows,[[10,30]]),/do not match/);
});
test('sample histories evict older blocks and keep distinct task groups apart',()=>{
  const {observe,take}=localityTracker(1,1);
  observe('backboardd',3,2,0,'compiled',40n);
  observe('backboardd',2,2,1,'decoded',44n);
  observe('backboardd',3,2,1,'decoded',40n);
  const bins=take();
  assert.equal(bins['backboardd workers'].first,1);
  assert.equal(bins['backboardd workers'].evictions,1);
  assert.equal(bins['backboardd workers'].comparisons,0);
  assert.equal(bins['backboardd leader'].samples,1);
  assert.equal(Object.keys(take()).length,0);
});

test('surface histories count alternating misses without repeating a frame',async()=>{
  const {observeReuse}=await import('./locality.mjs');
  const {observeScanout}=await import('./scanout.mjs');
  const {MetalDisplay}=await import('../app/metal-display.mjs');
  const frames=[],d=new MetalDisplay(1,1,f=>frames.push(f)),stats=observeScanout(d);
  observeReuse(d,stats,2);
  const staged=new Map([[1,{message:{pixels:new ArrayBuffer(4)}}]]);
  d.commit(staged,staged);
  for(const id of [1,2,1,2])d.present(id);
  d.commit(staged,new Map());
  for(const id of [1,3,2,0,2])d.present(id);
  assert.deepEqual([stats.unstaged,stats.afterHardware,stats.afterMiss,stats.afterCommit,stats.unseen],
    [7,1,1,1,4]);
  assert.equal(frames.length,1);
});

import {decodeSummary} from './report-slide.mjs';

test('decoded cache measurements combine disjoint intervals before normalizing',()=>{
  const counts={retired:2000000,decoded:100,compiledInsns:500000,slow:200,walkX:40,revalidated:100,
    decode:{gone:40,changed:2,host:3,evict:50,empty:5,nurseryResets:1,tenEvicted:2},
    regions:{compiles:10}};
  const segment={elapsedMs:240,counts};
  const r=decodeSummary([segment,{...segment,counts:{...counts,retired:3000000}}]);
  assert.deepEqual(r.perMillion,{decoded:40,gone:16,evict:20,compiles:4,slow:80,walkX:16,revalidated:40});
  assert.equal(r.gonePercent,40);
  assert.equal(r.jitPercent,20);
  assert.equal(r.elapsedMs,480);
  assert.equal(r.tenEvicted,4);
  assert.throws(()=>decodeSummary([null]),/Missing/);
  counts.decode.gone=0;
  assert.throws(()=>decodeSummary([segment]),/disagree/);
  counts.regions.compiles=-1;
  assert.throws(()=>decodeSummary([segment]),/Invalid/);
});
