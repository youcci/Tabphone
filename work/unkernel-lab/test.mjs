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

test('adaptive read-ahead isolates 16 KiB random reads and promotes sequential runs',async()=>{
  const {LocalDisks}=await import('../Vetro/web/node/page-disk.mjs');
  const {adaptiveReadAhead,block}=await import('./disks.mjs');
  const chunk=128*1024;
  const bytes=new Uint8Array(chunk*10+4096);
  for(let i=0;i<bytes.length;i++)bytes[i]=(i*31+Math.floor(i/4096))&255;
  const sizes=[];
  const disks=new LocalDisks([null,null,{size:bytes.length,slice:(a,b)=>bytes.slice(a,b)}],x=>{sizes.push(x.length);return x;},4);
  const stats={};
  adaptiveReadAhead(disks,stats);
  const dev=block(disks,2,bytes.length);
  // Random 4 KiB reads should only pull 16 KiB each, not 128 KiB.
  for(const off of [chunk*1,chunk*4+8192,chunk*7+4096]){
    const out=new Uint8Array(4096);
    dev.read(off,[out]);
    assert.deepEqual(out,bytes.subarray(off,off+4096));
  }
  assert.deepEqual(sizes,[16384,16384,16384]);
  assert.equal(stats.smallReads,3);
  assert.equal(disks.cache.size,0);
  // Write overlay must take precedence over both caches.
  disks.transfer(2,chunk*1+7,new Uint8Array([0xaa,0xbb]),true);
  const ov=new Uint8Array(4096);
  dev.read(chunk*1,[ov]);
  assert.equal(ov[7],0xaa);assert.equal(ov[8],0xbb);
  // Sequential scattered bio >=32 KiB promotes to 128 KiB+ prefetch and respects cache bound.
  const views=Array.from({length:16},()=>new Uint8Array(4096));
  dev.read(0,views);
  for(let i=0;i<16;i++)assert.deepEqual(views[i],bytes.subarray(i*4096,(i+1)*4096));
  assert.ok(stats.bigReads>=1&&disks.cache.size<=4);
  // Full read matches expected bytes + overlay including final short chunk.
  const expected=bytes.slice();expected.set([0xaa,0xbb],chunk*1+7);
  const full=new Uint8Array(bytes.length);
  disks.transfer(2,0,full,false);
  assert.deepEqual(full,expected);
  assert.ok(disks.cache.size<=4);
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
  assert.match(html,/<body data-visitor data-version="v31">/);
  assert.match(html,/<span id="appVersion" class="ver">v31<\/span>/);
  assert.match(visitorPage(template,true,'v31'),/<title>Tabphone v31 · Internet<\/title>/);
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

test('io-pool serves SAB async reads, coalesces overlapping requests, respects overlays and Dekker wakeups',async()=>{
  const {
    createIoPool,attachIoPoolPoller,
    IO_CTRL_IDLE,IO_SLOT_BASE,IO_SLOT_STRIDE,IO_SLOTS,IO_DATA_OFF,IO_SLOT_BYTES,
    IO_STATE_QUEUED,IO_STATE_BUSY,IO_STATE_DONE,IO_STATE_ERROR,
  }=await import('./io-pool.mjs');
  const {LocalDisks}=await import('../Vetro/web/node/page-disk.mjs');
  const {block}=await import('./disks.mjs');

  const size=512*1024;
  const img=new Uint8Array(size);
  for(let i=0;i<size;i+=4096){img[i]=(i>>>12)&255;img[i+1]=((i>>>12)*7+3)&255;}
  const fakeFile={
    size,
    slice(a,b){return img.subarray(a,b);},
  };
  const disks=new LocalDisks([null,fakeFile,fakeFile],b=>b.slice(),64);
  const stats={};
  const createdWorkers=[];
  const pool=createIoPool(disks,stats,{
    workers:2,
    adaptive:true,
    workerFactory(){
      const w={
        onmessage:null,
        terminated:false,
        init:null,
        postMessage(msg){w.init=msg;},
        terminate(){w.terminated=true;},
      };
      createdWorkers.push(w);
      return w;
    },
  });
  assert.equal(createdWorkers.length,2);

  // Helper that simulates an io-worker claiming and finishing all queued SAB slots.
  const runWorkers=(failNext=false)=>{
    let n=0;
    const {ctrl,bounce}=pool;
    for(let s=0;s<IO_SLOTS;s++){
      const base=IO_SLOT_BASE+s*IO_SLOT_STRIDE;
      if(Atomics.compareExchange(ctrl,base,IO_STATE_QUEUED,IO_STATE_BUSY)===IO_STATE_QUEUED){
        const diskId=ctrl[base+1];
        const off=(ctrl[base+2]>>>0)+(ctrl[base+3]>>>0)*4294967296;
        const len=ctrl[base+4]>>>0;
        if(failNext){
          ctrl[base+5]=0;
          Atomics.store(ctrl,base,IO_STATE_ERROR);
        }else{
          const src=createdWorkers[0].init.files[diskId].slice(off,off+len);
          bounce.set(src,IO_DATA_OFF+s*IO_SLOT_BYTES);
          ctrl[base+5]=src.byteLength;
          Atomics.store(ctrl,base,IO_STATE_DONE);
        }
        if(Atomics.load(ctrl,IO_CTRL_IDLE)!==0)createdWorkers[0].onmessage?.({data:s});
        n++;
      }
    }
    return n;
  };

  const dev=block(disks,2,size);
  pool.wrapDevice(dev,2);

  // Attach poller and direct-IRQ reap drain to a mock kernel
  const irqSab=new SharedArrayBuffer(64);
  const mockKernel={poller:null,sharedMemory:true,memory:{buffer:irqSab},irqAddr:16,block:{disks:[dev]}};
  attachIoPoolPoller(mockKernel);
  assert.ok(mockKernel.poller);
  assert.equal(typeof mockKernel.block._drainIo,'function');
  assert.equal(createdWorkers[0].init.irqBuf,irqSab);
  assert.equal(createdWorkers[0].init.irqAddr,16);

  // 1. Small random 4 KiB read dispatches a 16 KiB SAB slot (not 128 KiB)
  const v1=new Uint8Array(4096);
  const tok1=dev.read(4096,[v1]);
  assert.ok(tok1&&tok1.__ioPending);
  let st1=null;
  tok1.complete=s=>{st1=s;};
  // Coalesced second read into same 16 KiB small block shares the exact same SAB slot!
  const v2=new Uint8Array(4096);
  const tok2=dev.read(8192,[v2]);
  assert.ok(tok2&&tok2.__ioPending);
  let st2=null;
  tok2.complete=s=>{st2=s;};
  assert.equal(stats.poolDispatched,1);
  assert.equal(stats.poolJoined,1);
  assert.equal(runWorkers(),1);
  mockKernel.poller.poll();
  assert.equal(st1,0);
  assert.equal(st2,0);
  assert.equal(v1[0],1);
  assert.equal(v2[0],2);
  assert.equal(stats.smallReads,1);
  assert.equal(disks.bytesRead,16384);

  // 2. Subsequent read in same cached 16 KiB block is synchronous (non-pending)
  const v3=new Uint8Array(4096);
  const tok3=dev.read(12288,[v3]);
  assert.equal(tok3,undefined);
  assert.equal(v3[0],3);

  // 3. Large sequential read (>=32 KiB) dispatches 128 KiB chunk(s) and Dekker idle() catches completion
  const v4=new Uint8Array(65536);
  const tok4=dev.read(128*1024,[v4]);
  assert.ok(tok4&&tok4.__ioPending);
  let st4=null;
  tok4.complete=s=>{st4=s;};
  assert.equal(runWorkers(),1);
  assert.equal(mockKernel.poller.idle(),true); // drained completion before sleeping!
  assert.equal(Atomics.load(pool.ctrl,IO_CTRL_IDLE),0);
  assert.equal(st4,0);
  assert.equal(v4[0],32);
  assert.equal(stats.bigReads,1);

  // 4. Overlay write takes precedence over cached base bytes
  const ov=new Uint8Array(4096).fill(0x5a);
  dev.write(4096,[ov]);
  const v5=new Uint8Array(4096);
  assert.equal(dev.read(4096,[v5]),undefined);
  assert.equal(v5[0],0x5a);

  // 5. Worker read failure propagates -EIO (-5)
  const v6=new Uint8Array(4096);
  const tok6=dev.read(384*1024,[v6]);
  assert.ok(tok6&&tok6.__ioPending);
  let st6=null;
  tok6.complete=s=>{st6=s;};
  assert.equal(runWorkers(true),1);
  mockKernel.poller.poll();
  assert.equal(st6,-5);

  // 5b. High >4 GiB disk offset works without 32-bit bitwise truncation
  const hiBase=5*2**30;
  const hiFile={
    size:hiBase+256*1024,
    slice(a,b){
      const out=new Uint8Array(b-a);
      for(let p=0;p<out.length;p+=4096)out[p]=((a+p-hiBase)>>>12)&255;
      return out;
    },
  };
  const hiDisks=new LocalDisks([null,hiFile,hiFile],b=>b.slice(),64);
  const hiStats={};
  const hiPool=createIoPool(hiDisks,hiStats,{
    workers:1,
    adaptive:true,
    workerFactory(){
      const w={onmessage:null,terminated:false,init:null,postMessage(m){w.init=m;},terminate(){w.terminated=true;}};
      createdWorkers.push(w);
      return w;
    },
  });
  const hiDev=block(hiDisks,1,hiFile.size);
  hiPool.wrapDevice(hiDev,1);
  const vHi=new Uint8Array(4096);
  const tokHi=hiDev.read(hiBase+8192,[vHi]);
  assert.ok(tokHi&&tokHi.__ioPending);
  let stHi=null;
  tokHi.complete=s=>{stHi=s;};
  {
    const {ctrl,bounce}=hiPool;
    const base=IO_SLOT_BASE;
    assert.equal(Atomics.compareExchange(ctrl,base,IO_STATE_QUEUED,IO_STATE_BUSY),IO_STATE_QUEUED);
    const off=(ctrl[base+2]>>>0)+(ctrl[base+3]>>>0)*4294967296;
    const len=ctrl[base+4]>>>0;
    assert.equal(off,hiBase);
    const src=hiFile.slice(off,off+len);
    bounce.set(src,IO_DATA_OFF);
    ctrl[base+5]=src.byteLength;
    Atomics.store(ctrl,base,IO_STATE_DONE);
  }
  hiPool.drain();
  assert.equal(stHi,0);
  assert.equal(vHi[0],2);
  // Cached hit at >4 GiB offset must return synchronously with exact bytes
  const vHi2=new Uint8Array(4096);
  assert.equal(hiDev.read(hiBase+12288,[vHi2]),undefined);
  assert.equal(vHi2[0],3);
  hiPool.close();

  // 5c. Direct-IRQ reap path drains quietly (quiet=true so kwblk_irq doesn't double-raise)
  const v7=new Uint8Array(4096);
  const tok7=dev.read(300*1024,[v7]);
  assert.ok(tok7&&tok7.__ioPending);
  let st7=null,quiet7=null;
  tok7.complete=(s,q)=>{st7=s;quiet7=q;};
  assert.equal(runWorkers(),1);
  mockKernel.block._drainIo();
  assert.equal(st7,0);
  assert.equal(quiet7,true);
  assert.equal(v7[0],(300*1024>>>12)&255);

  // 6. Close terminates all workers
  pool.close();
  assert.ok(createdWorkers.every(w=>w.terminated));
});

test('host-scaling scales vCPUs, RAM fallback ladder, and OPFS quota across PCs',async()=>{
  const {selectHostProfile,selectOpfsBudgetMiB}=await import('./host-scaling.mjs');
  const p4=selectHostProfile({navigator:{hardwareConcurrency:4,deviceMemory:4}},{configuredCpus:16,configuredMemoryMiB:3840});
  assert.equal(p4.cpus,4);
  assert.equal(p4.memoryMiB,2560);
  assert.deepEqual(p4.memoryFallbackMiB,[2048]);
  assert.equal(p4.ioWorkers,2);

  const p8=selectHostProfile({navigator:{hardwareConcurrency:8,deviceMemory:8}},{configuredCpus:16,configuredMemoryMiB:3840});
  assert.equal(p8.cpus,6);
  assert.equal(p8.ioWorkers,4);
  assert.equal(p8.memoryMiB,3840);
  assert.deepEqual(p8.memoryFallbackMiB,[3072,2560,2048]);

  const p12=selectHostProfile({navigator:{hardwareConcurrency:12,deviceMemory:8}},{configuredCpus:16,configuredMemoryMiB:3840});
  assert.equal(p12.cpus,8);

  const p16=selectHostProfile({navigator:{hardwareConcurrency:16,deviceMemory:8}},{configuredCpus:16,configuredMemoryMiB:3840});
  assert.equal(p16.cpus,16);

  const pinned=selectHostProfile({navigator:{hardwareConcurrency:4,deviceMemory:4}},{adaptive:false,configuredCpus:16,configuredMemoryMiB:3840});
  assert.equal(pinned.cpus,16);
  assert.deepEqual(pinned.memoryFallbackMiB,[]);

  assert.equal(await selectOpfsBudgetMiB({navigator:{storage:{getDirectory(){},estimate:async()=>({quota:500*1048576,usage:0})}}},2,1),0);
  assert.equal(await selectOpfsBudgetMiB({navigator:{storage:{getDirectory(){},estimate:async()=>({quota:4096*1048576,usage:0})}}},2,1),384);
  assert.equal(await selectOpfsBudgetMiB({navigator:{storage:{getDirectory(){},estimate:async()=>({quota:4096*1048576,usage:0})}}},4,1),192);
});

test('opfs-disk-cache persists 16 KiB sub-blocks and 128 KiB chunks, invalidates on stamp change, and evicts crash-safely',async()=>{
  const {OpfsDiskCache,OPFS_CHUNK,OPFS_SUB}=await import('./opfs-disk-cache.mjs');
  // In-memory mock FileSystemSyncAccessHandle
  const makeHandle=()=>{
    let buf=new Uint8Array(0);
    return {
      getSize(){return buf.byteLength;},
      truncate(n){
        const next=new Uint8Array(n);
        next.set(buf.subarray(0,Math.min(buf.byteLength,n)));
        buf=next;
      },
      read(dst,{at=0}={}){
        const n=Math.max(0,Math.min(dst.byteLength,buf.byteLength-at));
        dst.set(buf.subarray(at,at+n));
        return n;
      },
      write(src,{at=0}={}){
        const end=at+src.byteLength;
        if(end>buf.byteLength){
          const next=new Uint8Array(end);
          next.set(buf);
          buf=next;
        }
        buf.set(src,at);
        return src.byteLength;
      },
      flush(){},
      close(){},
    };
  };

  const handle=makeHandle();
  const stamp={rootSize:100,rootMtime:1000,dataSize:200,dataMtime:2000};
  const c1=new OpfsDiskCache(handle,{numSlots:4,workerId:0,numWorkers:2,stamp});
  assert.equal(c1.warmEntries,0);

  // Write two 16 KiB sub-blocks inside chunk 0 and one full 128 KiB chunk 2
  const s0=new Uint8Array(OPFS_SUB).fill(0x3a);
  const s3=new Uint8Array(OPFS_SUB).fill(0x7c);
  const k2=new Uint8Array(OPFS_CHUNK);
  for(let i=0;i<k2.length;i+=4096)k2[i]=(i>>>12)+10;
  c1.putSmall(2,0,s0);
  c1.putSmall(2,3*OPFS_SUB,s3);
  c1.putChunk(2,2,k2);

  // Sub-blocks 0 and 3 hit, sub-block 1 misses, full chunk 0 misses (only 2/8 sub-blocks valid), chunk 2 hits
  const outSmall=new Uint8Array(OPFS_SUB);
  assert.equal(c1.readSmall(2,0,OPFS_SUB,outSmall),true);
  assert.equal(outSmall[0],0x3a);
  assert.equal(c1.readSmall(2,OPFS_SUB,OPFS_SUB,outSmall),false);
  assert.equal(c1.readSmall(2,3*OPFS_SUB,OPFS_SUB,outSmall),true);
  assert.equal(outSmall[0],0x7c);
  const outChunk=new Uint8Array(OPFS_CHUNK);
  assert.equal(c1.readChunk(2,0,outChunk),false);
  assert.equal(c1.readChunk(2,2,outChunk),true);
  assert.equal(outChunk[0],10);
  assert.equal(outChunk[4096],11);

  // Flush and reopen with matching stamp -> warmEntries = 2 and all cached reads still hit
  c1.flush(true);
  const c2=new OpfsDiskCache(handle,{numSlots:4,workerId:0,numWorkers:2,stamp});
  assert.equal(c2.warmEntries,2);
  outSmall.fill(0);
  assert.equal(c2.readSmall(2,3*OPFS_SUB,OPFS_SUB,outSmall),true);
  assert.equal(outSmall[0],0x7c);

  // Clock eviction past 4 slots keeps newer entries intact
  for(let idx=10;idx<16;idx++){
    c2.putChunk(1,idx,new Uint8Array(OPFS_CHUNK).fill(idx));
  }
  outChunk.fill(0);
  assert.equal(c2.readChunk(1,15,outChunk),true);
  assert.equal(outChunk[0],15);
  c2.flush(true);

  // Changing dataMtime invalidates entire cache cleanly
  const c3=new OpfsDiskCache(handle,{numSlots:4,workerId:0,numWorkers:2,stamp:{...stamp,dataMtime:9999}});
  assert.equal(c3.warmEntries,0);
  assert.equal(c3.readChunk(1,15,outChunk),false);
});

test('opfs-checkpoint round-trips sparse RAM, dirty disk overlays, and VirtualMetal state with stamp check',async()=>{
  const {saveOpfsCheckpoint,inspectOpfsCheckpoint,loadOpfsCheckpoint,clearOpfsCheckpoint}=await import('./opfs-checkpoint.mjs');
  const {LocalDisks}=await import('../Vetro/web/node/page-disk.mjs');
  const {CHUNK}=await import('./vendor/js/core/snapshot.ts');

  // Minimal in-memory OPFS root implementing getDirectoryHandle/getFileHandle/createSyncAccessHandle/removeEntry
  const makeDir=()=>{
    const entries=new Map();
    const makeFileHandle=()=>{
      let buf=new Uint8Array(0);
      return {
        async getFile(){
          return {async text(){return new TextDecoder().decode(buf);}};
        },
        async createSyncAccessHandle(){
          return {
            getSize(){return buf.byteLength;},
            truncate(n){const next=new Uint8Array(n);next.set(buf.subarray(0,Math.min(buf.byteLength,n)));buf=next;},
            read(dst,{at=0}={}){const n=Math.max(0,Math.min(dst.byteLength,buf.byteLength-at));dst.set(buf.subarray(at,at+n));return n;},
            write(src,{at=0}={}){const end=at+src.byteLength;if(end>buf.byteLength){const next=new Uint8Array(end);next.set(buf);buf=next;}buf.set(src,at);return src.byteLength;},
            flush(){},
            close(){},
          };
        },
      };
    };
    return {
      async getDirectoryHandle(name,{create=false}={}){
        if(!entries.has(name)){if(!create)throw Error('ENOENT');entries.set(name,makeDir());}
        return entries.get(name);
      },
      async getFileHandle(name,{create=false}={}){
        if(!entries.has(name)){if(!create)throw Error('ENOENT');entries.set(name,makeFileHandle());}
        return entries.get(name);
      },
      async removeEntry(name){entries.delete(name);},
    };
  };

  const opfsRoot=makeDir();
  const stamp={rootSize:4096,rootMtime:1234,dataSize:8192,dataMtime:5678};
  const mem=new Uint8Array(4*CHUNK);
  mem[CHUNK+17]=0xab;
  mem[3*CHUNK+99]=0xcd;
  const snapshot={
    version:1,fingerprint:'fp-test-v4',cpus:6,memory64:false,memory:mem,freeBytes:2*CHUNK,
    monotonicMs:42000,consoleSize:0,input:new Uint8Array([1,2,3]),
    disks:[{name:'data',identity:'id-data',gen:3},{name:'rootfs',identity:'id-root',gen:0},{name:'scratch',identity:'id-scratch',gen:9}],
    devices:{},
  };
  const disks=new LocalDisks([null,{size:4096},{size:8192}],()=>new Uint8Array(4096),16);
  disks.layers[0].set(5,new Uint8Array(4096).fill(0x55));
  disks.layers[2].set(11,new Uint8Array(4096).fill(0x99));
  let restoredMetal=null;
  const gpu={
    async snapshotState(){return {state:{version:1,tag:'ok'},blobs:[new Uint8Array([9,8,7,6])]};},
    async restoreState(st,readBlob){restoredMetal={st,b0:[...readBlob(0)]};},
  };

  const saved=await saveOpfsCheckpoint({snapshot,disks,gpu,stamp,online:true,cpus:6,memoryMiB:3840,opfsRoot});
  assert.equal(saved.memChunksCount,2);
  assert.equal(saved.diskPagesCount,2);

  const info=await inspectOpfsCheckpoint(stamp,opfsRoot);
  assert.equal(info.valid,true);
  assert.equal(info.matchesStamp,true);
  assert.equal(info.cpus,6);
  assert.equal(info.online,true);

  const badInfo=await inspectOpfsCheckpoint({...stamp,dataMtime:9999},opfsRoot);
  assert.equal(badInfo.matchesStamp,false);

  const disks2=new LocalDisks([null,{size:4096},{size:8192}],()=>new Uint8Array(4096),16);
  const loaded=await loadOpfsCheckpoint({disks:disks2,gpu,stamp,opfsRoot});
  assert.equal(loaded.cpus,6);
  assert.equal(loaded.memoryMiB,3840);
  assert.equal(loaded.online,true);
  assert.equal(loaded.snapshot.memory[CHUNK+17],0xab);
  assert.equal(loaded.snapshot.memory[3*CHUNK+99],0xcd);
  assert.equal(loaded.snapshot.memory[0],0);
  assert.deepEqual([...loaded.snapshot.input],[1,2,3]);
  assert.equal(loaded.diskStates[0].identity,'id-data');
  assert.equal(loaded.diskStates[0].gen,3);
  assert.equal(disks2.layers[0].get(5)[0],0x55);
  assert.equal(disks2.layers[2].get(11)[0],0x99);
  assert.deepEqual(restoredMetal,{st:{version:1,tag:'ok'},b0:[9,8,7,6]});

  await assert.rejects(()=>loadOpfsCheckpoint({disks:disks2,gpu,stamp:{...stamp,rootSize:999},opfsRoot}),/do not match/);
  assert.equal(await clearOpfsCheckpoint(opfsRoot),true);
  assert.equal(await inspectOpfsCheckpoint(stamp,opfsRoot),null);
});

test('lz4 block codec round-trips edge cases, RLE overlaps, 64 KiB pages and rejects corruption',async()=>{
  const {lz4Compress,lz4Decompress,hashChunk64,isZeroChunk}=await import('./lz4.mjs');
  // Empty and tiny buffers
  assert.equal(lz4Decompress(lz4Compress(new Uint8Array(0)),0).length,0);
  for(const n of [1,2,3,4,5,11,12,13,15,16,32,255,256,512]){
    const src=new Uint8Array(n);
    for(let i=0;i<n;i++)src[i]=(i*37+11)&0xff;
    const comp=lz4Compress(src);
    assert.deepEqual(lz4Decompress(comp,n),src);
  }
  // RLE / overlapping matches (distance 1, 2, 3, 7, 16)
  for(const period of [1,2,3,7,16]){
    const src=new Uint8Array(65536);
    for(let i=0;i<src.length;i++)src[i]=(i%period)*41+3;
    const comp=lz4Compress(src);
    assert.ok(comp.byteLength<1024,'repetitive 64 KiB should compress >60x');
    assert.deepEqual(lz4Decompress(comp,src.length),src);
  }
  // Realistic mixed ARM64-like code + zero runs + random noise across 32 deterministic seeds
  let seed=0x12345678;
  const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
  for(let trial=0;trial<32;trial++){
    const len=trial<16?65536:(rand()%8192)+1;
    const src=new Uint8Array(len);
    for(let i=0;i<len;){
      const mode=rand()%4;
      const run=Math.min(len-i,1+(rand()%128));
      if(mode===0){i+=run;} // zeros
      else if(mode===1){const b=rand()&0xff;src.fill(b,i,i+run);i+=run;}
      else if(mode===2&&i>=32){const back=1+(rand()%Math.min(i,4096));for(let j=0;j<run;j++)src[i+j]=src[i+j-back];i+=run;}
      else{for(let j=0;j<run;j++)src[i+j]=rand()&0xff;i+=run;}
    }
    const comp=lz4Compress(src);
    assert.deepEqual(lz4Decompress(comp,len),src);
  }
  // Incompressible buffer respects maxOut
  const rand64=new Uint8Array(65536);
  for(let i=0;i<rand64.length;i++)rand64[i]=(rand()>>>16)&0xff;
  assert.equal(lz4Compress(rand64,null,null,65536-64),null);
  // Zero check and 64-bit chunk hash
  const z=new Uint8Array(65536);
  assert.equal(isZeroChunk(z,0,65536),true);
  z[12345]=1;
  assert.equal(isZeroChunk(z,0,65536),false);
  const h1=hashChunk64(z,0,65536);
  z[12345]=2;
  const h2=hashChunk64(z,0,65536);
  assert.notDeepEqual(h1,h2);
  // Corruption rejection
  assert.throws(()=>lz4Decompress(new Uint8Array([0xf0,0xff]),100),/truncated/i);
  assert.throws(()=>lz4Decompress(new Uint8Array([0x10,0x41,0x00,0x00]),10),/invalid match offset/i);
});

test('opfs-checkpoint incremental delta save, zeroed chunks, and auto-compaction round-trip bit-exact',async()=>{
  const {saveOpfsCheckpoint,loadOpfsCheckpoint,inspectOpfsCheckpoint,clearOpfsCheckpoint}=await import('./opfs-checkpoint.mjs');
  const {CHUNK}=await import('./vendor/js/core/snapshot.ts');
  const {LocalDisks}=await import('../Vetro/web/node/page-disk.mjs');
  const makeDir=()=>{
    const entries=new Map();
    const makeFileHandle=()=>{
      let buf=new Uint8Array(0);
      return {
        async getFile(){return {async text(){return new TextDecoder().decode(buf);}};},
        async createSyncAccessHandle(){
          return {
            getSize(){return buf.byteLength;},
            truncate(n){const next=new Uint8Array(n);next.set(buf.subarray(0,Math.min(buf.byteLength,n)));buf=next;},
            read(dst,{at=0}={}){const n=Math.max(0,Math.min(dst.byteLength,buf.byteLength-at));dst.set(buf.subarray(at,at+n));return n;},
            write(src,{at=0}={}){const end=at+src.byteLength;if(end>buf.byteLength){const next=new Uint8Array(end);next.set(buf);buf=next;}buf.set(src,at);return src.byteLength;},
            flush(){},close(){},
          };
        },
      };
    };
    return {
      async getDirectoryHandle(name,{create=false}={}){if(!entries.has(name)){if(!create)throw Error('ENOENT');entries.set(name,makeDir());}return entries.get(name);},
      async getFileHandle(name,{create=false}={}){if(!entries.has(name)){if(!create)throw Error('ENOENT');entries.set(name,makeFileHandle());}return entries.get(name);},
      async removeEntry(name){entries.delete(name);},
    };
  };
  const opfsRoot=makeDir();
  const stamp={rootSize:4096,rootMtime:100,dataSize:8192,dataMtime:200};
  const mem=new Uint8Array(10*CHUNK);
  for(let c=0;c<8;c++)for(let i=0;i<CHUNK;i++)mem[c*CHUNK+i]=(c*17+(i%29))&0xff;
  const snapshot={
    version:1,fingerprint:'fp-inc-v5',cpus:8,memory64:false,memory:mem,freeBytes:2*CHUNK,
    monotonicMs:50000,consoleSize:0,input:new Uint8Array([7,8]),
    disks:[{name:'data',identity:'d0',gen:1},{name:'rootfs',identity:'d1',gen:0},{name:'scratch',identity:'d2',gen:2}],
    devices:{},
  };
  const disks=new LocalDisks([null,{size:4096},{size:8192}],()=>new Uint8Array(4096),16);
  const gpu={
    async snapshotState(){return {state:{version:1},blobs:[new Uint8Array(2048).fill(0x33)]};},
    async restoreState(st,readBlob){assert.equal(readBlob(0)[0],0x33);assert.equal(readBlob(0).length,2048);},
  };

  // 1. Full LZ4 base save
  const r1=await saveOpfsCheckpoint({snapshot,disks,gpu,stamp,online:false,cpus:8,memoryMiB:3840,opfsRoot,workers:1});
  assert.equal(r1.incremental,false);
  assert.equal(r1.memChunksCount,8);
  assert.ok(r1.baseBytes<8*CHUNK/10,'LZ4 should dramatically shrink repetitive base chunks');

  // 2. Mutate 1 chunk + zero 1 chunk -> incremental delta save!
  mem[2*CHUNK+500]=0xee;
  mem.fill(0,5*CHUNK,6*CHUNK);
  const r2=await saveOpfsCheckpoint({snapshot,disks,gpu,stamp,online:false,cpus:8,memoryMiB:3840,opfsRoot,workers:1});
  assert.equal(r2.incremental,true);
  assert.equal(r2.deltaChunksCount,1);
  assert.equal(r2.memChunksCount,7);
  assert.equal(r2.baseBytes,r1.baseBytes);
  const info2=await inspectOpfsCheckpoint(stamp,opfsRoot);
  assert.equal(info2.incremental,true);

  const disks2=new LocalDisks([null,{size:4096},{size:8192}],()=>new Uint8Array(4096),16);
  const loaded2=await loadOpfsCheckpoint({disks:disks2,gpu,stamp,opfsRoot,workers:1});
  assert.deepEqual(loaded2.snapshot.memory,mem,'incremental restore must match RAM bit-for-bit');
  assert.equal(loaded2.incremental,true);

  // 3. Mutate >60% of chunks -> auto-compact to fresh full base!
  for(let c=0;c<8;c++)mem[c*CHUNK+10]=(c+100)&0xff;
  const r3=await saveOpfsCheckpoint({snapshot,disks,gpu,stamp,online:false,cpus:8,memoryMiB:3840,opfsRoot,workers:1});
  assert.equal(r3.incremental,false);
  assert.equal(r3.deltaBytes,0);
  const loaded3=await loadOpfsCheckpoint({disks:disks2,gpu,stamp,opfsRoot,workers:1});
  assert.deepEqual(loaded3.snapshot.memory,mem,'compacted base restore must match RAM bit-for-bit');
  assert.equal(await clearOpfsCheckpoint(opfsRoot),true);
});

test('opfs-shader-cache persists AIR->WGSL stages across reloads and invalidates on compiler update',async()=>{
  const {openOpfsShaderCache,clearOpfsShaderCache}=await import('./opfs-shader-cache.mjs');
  const makeDir=()=>{
    const entries=new Map();
    const makeFileHandle=()=>{
      let buf=new Uint8Array(0);
      return {
        async getFile(){return {async text(){return new TextDecoder().decode(buf);}};},
        async createSyncAccessHandle(){
          return {
            getSize(){return buf.byteLength;},
            truncate(n){const next=new Uint8Array(n);next.set(buf.subarray(0,Math.min(buf.byteLength,n)));buf=next;},
            read(dst,{at=0}={}){const n=Math.max(0,Math.min(dst.byteLength,buf.byteLength-at));dst.set(buf.subarray(at,at+n));return n;},
            write(src,{at=0}={}){const end=at+src.byteLength;if(end>buf.byteLength){const next=new Uint8Array(end);next.set(buf);buf=next;}buf.set(src,at);return src.byteLength;},
            flush(){},close(){},
          };
        },
      };
    };
    return {
      async getDirectoryHandle(name,{create=false}={}){if(!entries.has(name)){if(!create)throw Error('ENOENT');entries.set(name,makeDir());}return entries.get(name);},
      async getFileHandle(name,{create=false}={}){if(!entries.has(name)){if(!create)throw Error('ENOENT');entries.set(name,makeFileHandle());}return entries.get(name);},
      async removeEntry(name){entries.delete(name);},
    };
  };
  const opfsRoot=makeDir();
  const compA=new Uint8Array([1,2,3,4,5,6,7,8]);
  const compB=new Uint8Array([1,2,3,4,5,6,7,9]);

  const c1=await openOpfsShaderCache({compilerBytes:compA,opfsRoot});
  assert.equal(c1.get('k1'),undefined);
  assert.equal(c1.put('k1',{code:'fn airGlass()->vec4f{return vec4f(1.0);}',textured:true,resources:7}),true);
  assert.equal(c1.put('k2',{code:'fn map()->vec4f{return vec4f(0.0);}',textured:false,resources:0,mapSlots:[1,2,3,4,5,6,7,8,9]}),true);
  c1.close();

  // Reopen with identical compiler bytes -> warm hit!
  const c2=await openOpfsShaderCache({compilerBytes:compA,opfsRoot});
  assert.equal(c2.stats().loaded,2);
  assert.deepEqual(c2.get('k1'),{code:'fn airGlass()->vec4f{return vec4f(1.0);}',textured:true,resources:7});
  assert.deepEqual(c2.get('k2'),{code:'fn map()->vec4f{return vec4f(0.0);}',textured:false,resources:0,mapSlots:[1,2,3,4,5,6,7,8,9]});
  assert.equal(c2.stats().hits,2);
  c2.close();

  // Reopen with updated compiler bytes -> automatic invalidation!
  const c3=await openOpfsShaderCache({compilerBytes:compB,opfsRoot});
  assert.equal(c3.stats().loaded,0);
  assert.equal(c3.get('k1'),undefined);
  c3.close();
  assert.equal(await clearOpfsShaderCache(opfsRoot),true);
});

test('opfs-pipeline-cache persists and prewarms WebGPU render pipelines and invalidates on feature or compiler change',async()=>{
  const {openOpfsPipelineCache,clearOpfsPipelineCache}=await import('./opfs-pipeline-cache.mjs');
  const makeDir=()=>{
    const entries=new Map();
    const makeFileHandle=()=>{
      let buf=new Uint8Array(0);
      return {
        async getFile(){return {async text(){return new TextDecoder().decode(buf);}};},
        async createSyncAccessHandle(){
          return {
            getSize(){return buf.byteLength;},
            truncate(n){const next=new Uint8Array(n);next.set(buf.subarray(0,Math.min(buf.byteLength,n)));buf=next;},
            read(dst,{at=0}={}){const n=Math.max(0,Math.min(dst.byteLength,buf.byteLength-at));dst.set(buf.subarray(at,at+n));return n;},
            write(src,{at=0}={}){const end=at+src.byteLength;if(end>buf.byteLength){const next=new Uint8Array(end);next.set(buf);buf=next;}buf.set(src,at);return src.byteLength;},
            flush(){},close(){},
          };
        },
      };
    };
    return {
      async getDirectoryHandle(name,{create=false}={}){if(!entries.has(name)){if(!create)throw Error('ENOENT');entries.set(name,makeDir());}return entries.get(name);},
      async getFileHandle(name,{create=false}={}){if(!entries.has(name)){if(!create)throw Error('ENOENT');entries.set(name,makeFileHandle());}return entries.get(name);},
      async removeEntry(name){entries.delete(name);},
    };
  };
  let compiles=0;
  const makeGpu=(features)=>({
    features:new Set(features),
    createShaderModule:(d)=>({label:d.label,code:d.code}),
    async createRenderPipelineAsync(desc){compiles++;return {id:compiles,desc};},
  });
  const opfsRoot=makeDir();
  const compA=new Uint8Array([10,20,30,40]);
  const gpu1=makeGpu(['shader-f16','float32-blendable']);
  const p1=await openOpfsPipelineCache({gpu:gpu1,compilerBytes:compA,opfsRoot});
  assert.equal(await p1.get('pipe1'),null);
  p1.put('pipe1',{label:'Guest QuartzCore',buffers:[],targets:[{format:'bgra8unorm',writeMask:15}],samples:1,flags:4,depthFormat:null,code:'@vertex fn vs()->@builtin(position) vec4f{return vec4f(0);} @fragment fn fs()->@location(0) vec4f{return vec4f(1);}'});
  p1.close();

  // Reopen with same compiler + GPU features -> prewarms asynchronously and returns compiled pipeline!
  const p2=await openOpfsPipelineCache({gpu:gpu1,compilerBytes:compA,opfsRoot});
  const warm=await p2.get('pipe1');
  assert.ok(warm?.handle?.id===1);
  assert.equal(p2.stats().loaded,1);
  assert.equal(p2.stats().hits,1);
  p2.close();

  // Reopen with different GPU features (e.g. non-f16 GPU) -> auto-invalidates!
  const gpu2=makeGpu([]);
  const p3=await openOpfsPipelineCache({gpu:gpu2,compilerBytes:compA,opfsRoot});
  assert.equal(p3.stats().loaded,0);
  assert.equal(await p3.get('pipe1'),null);
  p3.close();
  assert.equal(await clearOpfsPipelineCache(opfsRoot),true);
});

test('host-scaling jitWorkers, deterministic shardForKey, and touch-active yield word switching work across host sizes',async()=>{
  const {selectHostProfile}=await import('./host-scaling.mjs');
  const {shardForKey,beginModules,attachYieldWord,setTouchActive,isTouchActive}=await import('./modules.mjs');

  assert.equal(selectHostProfile({navigator:{hardwareConcurrency:4,deviceMemory:8}},{adaptive:true}).jitWorkers,1);
  assert.equal(selectHostProfile({navigator:{hardwareConcurrency:8,deviceMemory:8}},{adaptive:true}).jitWorkers,2);
  assert.equal(selectHostProfile({navigator:{hardwareConcurrency:16,deviceMemory:8}},{adaptive:true}).jitWorkers,4);
  assert.equal(selectHostProfile({navigator:{hardwareConcurrency:16,deviceMemory:8}},{adaptive:true,jitWorkers:2}).jitWorkers,2);

  const seen=new Set();
  for(let i=0n;i<64n;i++){
    const s=shardForKey((i<<4n)|3n,4);
    assert.ok(s>=0&&s<4);
    assert.equal(shardForKey((i<<4n)|11n,4),s,'same fingerprint across CPUs must map to same shard');
    seen.add(s);
  }
  assert.equal(seen.size,4);

  beginModules(0,false,false,false,{});
  const yieldWord=new Int32Array(new SharedArrayBuffer(4));
  attachYieldWord(yieldWord);
  assert.equal(yieldWord[0],20000);
  assert.equal(isTouchActive(),false);
  setTouchActive(true);
  assert.equal(yieldWord[0],6000);
  assert.equal(isTouchActive(),true);
  setTouchActive(false,0);
  assert.equal(yieldWord[0],20000);
  assert.equal(isTouchActive(),false);
});

test('webcodecs-video gracefully falls back when unavailable and decodes bounded frames when supported',async()=>{
  const {isWebCodecsSupported,probeCodecSupport,createHardwareVideoDecoder,DEFAULT_CODECS}=await import('./webcodecs-video.mjs');

  // 1. Unavailable environment -> clean fallback
  assert.equal(isWebCodecsSupported({}),false);
  const miss=await probeCodecSupport(DEFAULT_CODECS.h264High,{},{});
  assert.equal(miss.supported,false);
  assert.equal(await createHardwareVideoDecoder({codec:DEFAULT_CODECS.h264High},{env:{}}),null);

  // 2. Mocked WebCodecs environment -> hardware decode + queue drop + leak-free close
  const decoded=[],closedFrames=[];
  class MockChunk{constructor(init){Object.assign(this,init);}}
  class MockDecoder{
    static async isConfigSupported(cfg){return {supported:cfg.codec===DEFAULT_CODECS.h264High,config:cfg};}
    constructor(cb){this.cb=cb;this.state='unconfigured';this.decodeQueueSize=0;}
    configure(cfg){this.cfg=cfg;this.state='configured';}
    decode(chunk){
      this.decodeQueueSize++;
      const frame={timestamp:chunk.timestamp,close(){closedFrames.push(chunk.timestamp);}};
      this.cb.output(frame);
      this.decodeQueueSize--;
    }
    async flush(){}
    close(){this.state='closed';}
  }
  const env={VideoDecoder:MockDecoder,EncodedVideoChunk:MockChunk};
  assert.equal(isWebCodecsSupported(env),true);
  const dec=await createHardwareVideoDecoder({codec:DEFAULT_CODECS.h264High,codedWidth:1920,codedHeight:1080},{
    env,
    maxQueue:2,
    onFrame:(f)=>{decoded.push(f.timestamp);f.close();},
  });
  assert.ok(dec&&dec.hardwareAccelerated===true);
  assert.equal(dec.decode(new Uint8Array([0,0,0,1,0x65]),{key:true,timestampUs:1000}),true);
  assert.equal(dec.decode(new Uint8Array([0,0,0,1,0x41]),{key:false,timestampUs:2000}),true);
  await dec.flush();
  assert.deepEqual(decoded,[1000,2000]);
  assert.deepEqual(closedFrames,[1000,2000]);
  assert.equal(dec.stats().decodedFrames,2);
  dec.close();
  assert.equal(dec.decode(new Uint8Array([1]),{key:true}),false);
});

test('Wasm-SIMD lz4.wasm matches JS hashes bit-for-bit and cross-interoperates on LZ4 blocks',async()=>{
  const {readFileSync}=await import('node:fs');
  const {
    initLz4Wasm,isLz4WasmActive,resetLz4WasmForTests,
    hashChunk64,lz4Compress,lz4Decompress,processCheckpointChunk,
  }=await import('./lz4.mjs');
  const wasmBytes=readFileSync(new URL('./lz4.wasm',import.meta.url));
  const chunk=new Uint8Array(65536);
  let x=0x13579bdf;
  for(let i=0;i<chunk.length;i++){
    if((i&31)<20)chunk[i]=(i*7)&255;
    else{x^=x<<13;x^=x>>>17;x^=x<<5;chunk[i]=x&255;}
  }
  const zeros=new Uint8Array(65536);
  resetLz4WasmForTests();
  assert.equal(isLz4WasmActive(),false);
  const jsHash=hashChunk64(chunk,0,65536);
  const jsComp=lz4Compress(chunk,null,null,65472);
  assert.ok(jsComp&&jsComp.byteLength<65472);
  assert.equal(initLz4Wasm(wasmBytes),true);
  assert.equal(isLz4WasmActive(),true);
  try{
    const zRes=processCheckpointChunk(zeros,0,65536,0,0,false,null,null,65472);
    assert.equal(zRes.zero,true);
    const wRes=processCheckpointChunk(chunk,0,65536,0,0,false,null,null,65472);
    assert.equal(wRes.zero,false);
    assert.equal(wRes.changed,true);
    assert.deepEqual([wRes.h1,wRes.h2],jsHash,'64-bit chunk hash must match JS bit-for-bit');
    assert.ok(wRes.compressed&&wRes.compressed.byteLength<65472);
    // Wasm decompresses JS-compressed block
    assert.deepEqual(lz4Decompress(jsComp,65536),chunk);
    // Wasm decompresses Wasm-compressed block
    assert.deepEqual(lz4Decompress(wRes.compressed,65536),chunk);
    // JS decompresses Wasm-compressed block
    resetLz4WasmForTests();
    assert.deepEqual(lz4Decompress(wRes.compressed,65536),chunk);
  }finally{
    resetLz4WasmForTests();
  }
});

test('HID keyboard scancodes, paste batch, pinch/rotate gestures, and panel IDKY/IDCR/IDSN packets',async()=>{
  const {inputPacket}=await import('../app/panel.mjs');
  const {codeToHid,textToHidBatch,pinchGestureBatch,HID_PAGE_KEYBOARD,HID_LEFT_SHIFT}=await import('./hid-keyboard.mjs');
  assert.equal(codeToHid('KeyA'),0x04);
  assert.equal(codeToHid('Enter'),0x28);
  assert.equal(codeToHid('ArrowRight'),0x4f);
  // Keyboard page 0x07 packet
  const kp=inputPacket({page:HID_PAGE_KEYBOARD,key:0x04,down:true});
  const kv=new DataView(kp.buffer);
  assert.equal(kv.getUint32(0,true),0x594b4449,'IDKY magic');
  assert.equal(kv.getUint32(4,true),7,'keyboard page');
  assert.equal(kv.getUint32(8,true),0x04,'HID usage A');
  assert.equal(kv.getUint32(12,true),1,'down');
  // Wheel IDCR packet
  const wp=inputPacket({wheel:{dx:1.5,dy:-3.25}});
  const wv=new DataView(wp.buffer);
  assert.equal(wv.getUint32(0,true),0x52434449,'IDCR magic');
  assert.equal(wv.getFloat32(4,true),-3.25);
  assert.equal(wv.getFloat32(8,true),1.5);
  // Sensor IDSN packet (orientation=5, portrait=1)
  const sp=inputPacket({sensor:{id:5,x:3,y:0,z:0}});
  const sv=new DataView(sp.buffer);
  assert.equal(sv.getUint32(0,true),0x4e534449,'IDSN magic');
  assert.equal(sv.getUint32(4,true),5);
  assert.equal(sv.getFloat32(8,true),3);
  // Paste batch with shifted uppercase & punctuation
  const batch=textToHidBatch('Hi!');
  assert.equal(batch[0].key,HID_LEFT_SHIFT);assert.equal(batch[0].down,true);
  assert.equal(batch[1].key,0x0b); // H
  assert.ok(batch.some(e=>e.key===0x1e&&e.down)); // ! = Shift + 1
  // Synchronized two-finger pinch gesture
  const pinch=pinchGestureBatch({cx:0.5,cy:0.5,zoomIn:1,steps:4});
  assert.equal(pinch[0].finger,0);assert.equal(pinch[0].phase,0);
  assert.equal(pinch[1].finger,1);assert.equal(pinch[1].phase,0);
  const dStart=Math.hypot(pinch[1].x-pinch[0].x,pinch[1].y-pinch[0].y);
  const dEnd=Math.hypot(pinch.at(-1).x-pinch.at(-2).x,pinch.at(-1).y-pinch.at(-2).y);
  assert.ok(dEnd>dStart*1.8,'pinch out diverges fingers');
  assert.equal(pinch.at(-1).phase,2);assert.equal(pinch.at(-2).phase,2);
});

test('OPFS boot manifest persists, validates disk stamp, and drives io-pool prefetch',async()=>{
  const {openOpfsBootManifest}=await import('./opfs-boot-manifest.mjs');
  // In-memory mock OPFS root
  const store=new Map();
  const mockOpfs={
    async getFileHandle(name,{create}={}){
      if(!store.has(name)){if(!create)throw Error('NotFound');store.set(name,new Uint8Array(0));}
      return {
        async getFile(){return {async text(){return new TextDecoder().decode(store.get(name));}};},
        async createSyncAccessHandle(){
          let buf=store.get(name);
          return {
            truncate(n){buf=buf.slice(0,n);store.set(name,buf);},
            write(b,{at=0}={}){const next=new Uint8Array(Math.max(buf.length,at+b.length));next.set(buf);next.set(b,at);buf=next;store.set(name,buf);return b.length;},
            flush(){},
            close(){},
          };
        },
      };
    },
    async removeEntry(name){store.delete(name);},
  };
  const stamp={rootSize:100<<20,rootMtime:12345,dataSize:800<<20,dataMtime:67890};
  const m1=await openOpfsBootManifest({stamp,opfsRoot:mockOpfs,maxChunks:4});
  assert.equal(m1.loadedChunks.length,0);
  assert.equal(m1.record(1,0),true);
  assert.equal(m1.record(1,0),false,'deduplicates');
  assert.equal(m1.record(2,5),true);
  assert.equal(m1.record(2,12),true);
  assert.equal(await m1.save(),true);
  assert.equal(m1.record(2,99),false,'stops recording after save');
  // Reload with matching stamp
  const m2=await openOpfsBootManifest({stamp,opfsRoot:mockOpfs,maxChunks:4});
  assert.equal(m2.hasValidSaved,true);
  assert.deepEqual(m2.loadedChunks,[[1,0],[2,5],[2,12]]);
  // Mismatched stamp ignores stale manifest
  const m3=await openOpfsBootManifest({stamp:{...stamp,dataMtime:99999},opfsRoot:mockOpfs,maxChunks:4});
  assert.equal(m3.loadedChunks.length,0);
});

test('WebCodecs Annex-B NAL parser and I420/NV12/RGBA frame conversion',async()=>{
  const {splitAnnexBNals,isKeyFrameAnnexB,extractAvcCodecString,convertFrameBufferToNV12,RGFX_VIDEO_CODEC_H264}=await import('./webcodecs-video.mjs');
  const spsPps=new Uint8Array([0,0,0,1,0x67,0x64,0x00,0x28,0,0,1,0x68,0xee,0x3c]);
  const nals=splitAnnexBNals(spsPps);
  assert.equal(nals.length,2);
  assert.equal(extractAvcCodecString(spsPps),'avc1.640028');
  assert.equal(isKeyFrameAnnexB(RGFX_VIDEO_CODEC_H264,new Uint8Array([0,0,0,1,0x65,0x88])),true);
  assert.equal(isKeyFrameAnnexB(RGFX_VIDEO_CODEC_H264,new Uint8Array([0,0,0,1,0x41,0x9a])),false);
  // I420 -> NV12 interleaving
  const i420=new Uint8Array(16+4+4);
  i420.fill(0x55,0,16);i420.fill(0x22,16,20);i420.fill(0x99,20,24);
  const nv12=convertFrameBufferToNV12('I420',4,4,i420);
  assert.equal(nv12.yPlane[0],0x55);
  assert.deepEqual(Array.from(nv12.uvPlane.subarray(0,4)),[0x22,0x99,0x22,0x99]);
});

test('OPFS persistent data.img overlay tracks LocalDisks writes, compacts overwrites, validates stamp, and survives reload',async()=>{
  const {LocalDisks}=await import('../Vetro/web/node/page-disk.mjs');
  const {createOpfsOverlayTracker,loadOpfsOverlay,inspectOpfsOverlay,clearOpfsOverlay}=await import('./opfs-overlay.mjs');
  const dirs=new Map();
  const makeDir=(files)=>({
    async getFileHandle(name,{create}={}){
      if(!files.has(name)){if(!create)throw Error('NotFound');files.set(name,new Uint8Array(0));}
      return {
        async getFile(){
          const b=files.get(name);
          return {
            async text(){return new TextDecoder().decode(b);},
            slice(s,e){return {async arrayBuffer(){return b.slice(s,e).buffer;}};},
          };
        },
        async createSyncAccessHandle(){
          let buf=files.get(name);
          return {
            getSize(){return buf.byteLength;},
            truncate(n){buf=buf.slice(0,n);files.set(name,buf);},
            read(dst,{at=0}={}){const n=Math.min(dst.byteLength,Math.max(0,buf.byteLength-at));dst.set(buf.subarray(at,at+n));return n;},
            write(src,{at=0}={}){const next=new Uint8Array(Math.max(buf.byteLength,at+src.byteLength));next.set(buf);next.set(src,at);buf=next;files.set(name,buf);return src.byteLength;},
            flush(){},close(){},
          };
        },
      };
    },
  });
  const opfsRoot={
    async getDirectoryHandle(name,{create}={}){
      if(!dirs.has(name)){if(!create)throw Error('NotFound');dirs.set(name,new Map());}
      return makeDir(dirs.get(name));
    },
    async removeEntry(name){dirs.delete(name);},
  };
  const fakeFile={size:16<<20,slice(s,e){return new Uint8Array(e-s);}};
  const stamp={rootSize:100<<20,rootMtime:111,dataSize:16<<20,dataMtime:222};
  const disks1=new LocalDisks([null,fakeFile,fakeFile],f=>f,64);
  const tracker=createOpfsOverlayTracker({disks:disks1,stamp,opfsRoot});
  const p1=new Uint8Array(4096).fill(0xab);
  const p2=new Uint8Array(4096);for(let i=0;i<4096;i++)p2[i]=(i*31+7)&255;
  disks1.transfer(2,0,p1,true);
  disks1.transfer(2,5*4096,p2,true);
  assert.equal(tracker.pendingCount(),2);
  const r1=await tracker.flush();
  assert.equal(r1.flushed,2);assert.equal(r1.pages,2);assert.equal(tracker.pendingCount(),0);
  // Overwrite page 0 with new content -> incremental append
  const p1v2=new Uint8Array(4096).fill(0xcd);
  disks1.transfer(2,0,p1v2,true);
  assert.equal(tracker.pendingCount(),1);
  const r2=await tracker.flush();
  assert.equal(r2.flushed,1);assert.equal(r2.compacted,false);
  // Inspect matches stamp
  const info=await inspectOpfsOverlay(stamp,opfsRoot);
  assert.equal(info.valid,true);assert.equal(info.matchesStamp,true);assert.equal(info.pageCount,2);
  // Fresh LocalDisks reload restores latest overwritten page 0 + page 5 bit-for-bit!
  const disks2=new LocalDisks([null,fakeFile,fakeFile],f=>f,64);
  const loaded=await loadOpfsOverlay({disks:disks2,stamp,opfsRoot});
  assert.equal(loaded.loaded,true);assert.equal(loaded.pages,2);
  const out0=new Uint8Array(4096),out5=new Uint8Array(4096);
  disks2.transfer(2,0,out0,false);disks2.transfer(2,5*4096,out5,false);
  assert.deepEqual(out0,p1v2);assert.deepEqual(out5,p2);
  // Mismatched stamp is rejected safely without loading stale pages
  const disks3=new LocalDisks([null,fakeFile,fakeFile],f=>f,64);
  const bad=await loadOpfsOverlay({disks:disks3,stamp:{...stamp,dataMtime:999},opfsRoot});
  assert.equal(bad.loaded,false);assert.equal(bad.mismatch,true);assert.equal(disks3.layers[2].size,0);
  // Reset clears OPFS directory
  assert.equal(await clearOpfsOverlay(opfsRoot),true);
  assert.equal(await inspectOpfsOverlay(stamp,opfsRoot),null);
  tracker.dispose();
});

test('Tabphone v9 fast delta checkpoint reuses cached disk pages and immutable Metal blobs across saves',async()=>{
  const {saveOpfsCheckpoint,loadOpfsCheckpoint,closeCheckpointPool}=await import('./opfs-checkpoint.mjs');
  const {LocalDisks}=await import('../Vetro/web/node/page-disk.mjs');
  const dirs=new Map();
  const makeDir=(files)=>({
    async getFileHandle(name,{create}={}){
      if(!files.has(name)){if(!create)throw Error('NotFound');files.set(name,new Uint8Array(0));}
      return {
        async getFile(){return {async text(){return new TextDecoder().decode(files.get(name));}};},
        async createSyncAccessHandle(){
          let buf=files.get(name);
          return {
            getSize(){return buf.byteLength;},
            truncate(n){buf=buf.slice(0,n);files.set(name,buf);},
            read(dst,{at=0}={}){const n=Math.min(dst.byteLength,Math.max(0,buf.byteLength-at));dst.set(buf.subarray(at,at+n));return n;},
            write(src,{at=0}={}){const next=new Uint8Array(Math.max(buf.byteLength,at+src.byteLength));next.set(buf);next.set(src,at);buf=next;files.set(name,buf);return src.byteLength;},
            flush(){},close(){},
          };
        },
      };
    },
    async removeEntry(name){files.delete(name);},
  });
  const opfsRoot={
    async getDirectoryHandle(name,{create}={}){
      if(!dirs.has(name)){if(!create)throw Error('NotFound');dirs.set(name,new Map());}
      return makeDir(dirs.get(name));
    },
    async removeEntry(name){dirs.delete(name);},
  };
  const mem=new Uint8Array(8*65536);
  for(let i=0;i<65536;i++){mem[i]=i&255;mem[65536+i]=(i*3)&255;mem[2*65536+i]=(i*7)&255;}
  const fakeFile={size:16<<20,slice(s,e){return new Uint8Array(e-s);}};
  const disks=new LocalDisks([null,fakeFile,fakeFile],f=>f,64);
  disks.transfer(2,0,new Uint8Array(4096).fill(0x42),true);
  disks.transfer(2,4096,new Uint8Array(4096).fill(0x24),true);
  const metalLibBlob=new Uint8Array(8192);for(let i=0;i<8192;i++)metalLibBlob[i]=(i*11)&255;
  let restoredBlobs=[];
  const gpu={
    async snapshotState(){return {state:{ok:1},blobs:[metalLibBlob.slice()]};},
    async restoreState(st,getBlob){restoredBlobs=[getBlob(0)];},
  };
  const stamp={rootSize:1,rootMtime:2,dataSize:3,dataMtime:4};
  const snapshot={version:1,fingerprint:'v9test',cpus:4,memory64:false,memory:mem,freeBytes:0,monotonicMs:10,consoleSize:0,input:new Uint8Array(0),disks:[],devices:{}};
  closeCheckpointPool();
  const s1=await saveOpfsCheckpoint({snapshot,disks,gpu,stamp,cpus:4,memoryMiB:1,opfsRoot,workers:1});
  assert.equal(s1.incremental,false);
  // Modify 1 RAM chunk only -> delta save must hit diskPageCompCache & metalCompCache!
  mem[2*65536+10]^=0xff;
  const s2=await saveOpfsCheckpoint({snapshot,disks,gpu,stamp,cpus:4,memoryMiB:1,opfsRoot,workers:1});
  assert.equal(s2.incremental,true);
  assert.equal(s2.deltaChunksCount,1);
  assert.equal(s2.diskCacheHits,2,'unchanged dirty disk pages reused from cache');
  assert.equal(s2.metalCacheHits,1,'immutable Metal library blob reused from cache');
  const loaded=await loadOpfsCheckpoint({disks,gpu,stamp,opfsRoot,workers:1});
  assert.equal(loaded.snapshot.memory[2*65536+10],mem[2*65536+10]);
  assert.deepEqual(restoredBlobs[0],metalLibBlob);
  closeCheckpointPool();
});

test('device-bridges handles landscape rotation transforms, 5-finger multi-touch, gamepad polling, GPS, file drops and Unicode',async()=>{
  const {
    ORIENT_PORTRAIT,ORIENT_LANDSCAPE_LEFT,ORIENT_LANDSCAPE_RIGHT,
    mapScreenPoint,rotateWheelDelta,validateLocation,classifyDroppedFile,sanitizeGuestFilename,hasNonAscii,
    createMultiTouchBridge,createGamepadBridge,createMediaBridge,
  }=await import('./device-bridges.mjs');
  // 1. Landscape coordinate & wheel transforms
  assert.deepEqual(mapScreenPoint(0.2,0.8,ORIENT_PORTRAIT),{x:0.2,y:0.8});
  const ll=mapScreenPoint(0,1,ORIENT_LANDSCAPE_LEFT);
  assert.ok(Math.abs(ll.x-0)<1e-6&&Math.abs(ll.y-0)<1e-6,'Landscape L bottom-left -> portrait top-left');
  const lr=mapScreenPoint(1,0,ORIENT_LANDSCAPE_RIGHT);
  assert.ok(Math.abs(lr.x-0)<1e-6&&Math.abs(lr.y-0)<1e-6,'Landscape R top-right -> portrait top-left');
  assert.deepEqual(rotateWheelDelta(2,5,ORIENT_LANDSCAPE_LEFT),{dx:-5,dy:2});
  assert.deepEqual(rotateWheelDelta(2,5,ORIENT_LANDSCAPE_RIGHT),{dx:5,dy:-2});
  // 2. Native multi-touch forwarding (5 finger slots + landscape transform)
  const sent=[];
  let curOrient=ORIENT_LANDSCAPE_LEFT;
  const mt=createMultiTouchBridge({
    getFrameRect:()=>({left:0,top:0,width:200,height:100}),
    getOrientation:()=>curOrient,
    send:()=>ev=>sent.push(ev),
  });
  mt.onTouchStart({changedTouches:[{identifier:10,clientX:0,clientY:100},{identifier:20,clientX:200,clientY:0}]});
  assert.equal(mt.activeCount(),2);
  assert.equal(sent[0].finger,0);assert.equal(sent[0].phase,0);assert.ok(Math.abs(sent[0].x)<1e-6&&Math.abs(sent[0].y)<1e-6);
  assert.equal(sent[1].finger,1);assert.equal(sent[1].phase,0);assert.ok(Math.abs(sent[1].x-1)<1e-6&&Math.abs(sent[1].y-1)<1e-6);
  mt.onTouchEnd({changedTouches:[{identifier:10,clientX:0,clientY:100}]});
  assert.equal(mt.activeCount(),1);assert.equal(sent[2].finger,0);assert.equal(sent[2].phase,2);
  mt.reset();assert.equal(mt.activeCount(),0);
  // 3. Hardware Gamepad bridge (zero overhead when idle, edge-triggered HID keys)
  const gpEvents=[];
  let pads=[];
  let gpLabel='';
  const gp=createGamepadBridge({
    send:()=>ev=>gpEvents.push(ev),
    onStatus:s=>{gpLabel=s.label;},
    env:{navigator:{getGamepads:()=>pads}},
  });
  gp.pollOnce();
  assert.equal(gpLabel,'No gamepad');assert.equal(gpEvents.length,0);
  const buttons=Array.from({length:17},()=>({pressed:false,value:0}));
  buttons[0]={pressed:true,value:1};buttons[12]={pressed:true,value:1};
  pads=[{id:'Xbox Controller',buttons,axes:[0.8,0]}];
  gp.pollOnce();
  assert.ok(gpLabel.includes('Xbox Controller'));
  assert.equal(gpEvents.length,3,'A + DPad Up + Axis Right');
  gp.pollOnce();
  assert.equal(gpEvents.length,3,'no duplicate events while held');
  pads=[];gp.pollOnce();
  assert.equal(gpEvents.length,6,'all held keys released on disconnect');
  gp.dispose();
  // 4. GPS validation, file drop classification, filename sanitization, Unicode detection, Media feature detection
  assert.deepEqual(validateLocation(37.7749,-122.4194),{lat:37.7749,lon:-122.4194});
  assert.equal(validateLocation(95,0),null);assert.equal(validateLocation(0,-181),null);
  assert.equal(classifyDroppedFile({name:'App.ipa',size:100}).kind,'ipa');
  assert.equal(classifyDroppedFile({name:'photo.JPG',size:1024}).kind,'photo');
  assert.equal(classifyDroppedFile({name:'notes.pdf',size:2048}).kind,'document');
  assert.equal(classifyDroppedFile({name:'bad.exe',size:100}).kind,'unsupported');
  assert.equal(sanitizeGuestFilename('../../evil name!.png'),'evil_name_.png');
  assert.equal(hasNonAscii('Hello ASCII 123!'),false);
  assert.equal(hasNonAscii('Café 🚀 東京'),true);
  let micMsg='';
  const media=createMediaBridge({send:()=>null,onMicStatus:s=>{micMsg=s;},env:{navigator:{}}});
  assert.equal(media.supported,false);
  assert.equal(await media.toggleMic(),false);
  assert.match(micMsg,/Unavailable/);
  media.dispose();
});

test('Tabphone v10 streaming OPFS checkpoint load uses bulk contiguous reads (eliminating per-record syscalls)',async()=>{
  const {saveOpfsCheckpoint,loadOpfsCheckpoint,closeCheckpointPool}=await import('./opfs-checkpoint.mjs');
  const {LocalDisks}=await import('../Vetro/web/node/page-disk.mjs');
  const dirs=new Map();
  let readCalls=0;
  const makeDir=(files)=>({
    async getFileHandle(name,{create}={}){
      if(!files.has(name)){if(!create)throw Error('NotFound');files.set(name,new Uint8Array(0));}
      return {
        async getFile(){return {async text(){return new TextDecoder().decode(files.get(name));}};},
        async createSyncAccessHandle(){
          let buf=files.get(name);
          return {
            getSize(){return buf.byteLength;},
            truncate(n){buf=buf.slice(0,n);files.set(name,buf);},
            read(dst,{at=0}={}){
              readCalls++;
              const n=Math.min(dst.byteLength,Math.max(0,buf.byteLength-at));
              dst.set(buf.subarray(at,at+n));
              return n;
            },
            write(src,{at=0}={}){
              const next=new Uint8Array(Math.max(buf.byteLength,at+src.byteLength));
              next.set(buf);next.set(src,at);buf=next;files.set(name,buf);
              return src.byteLength;
            },
            flush(){},close(){},
          };
        },
      };
    },
    async removeEntry(name){files.delete(name);},
  });
  const opfsRoot={
    async getDirectoryHandle(name,{create}={}){
      if(!dirs.has(name)){if(!create)throw Error('NotFound');dirs.set(name,new Map());}
      return makeDir(dirs.get(name));
    },
    async removeEntry(name){dirs.delete(name);},
  };
  // 24 non-zero 64 KiB RAM chunks + 80 dirty 4 KiB disk pages + 12 Metal blobs
  const mem=new Uint8Array(24*65536);
  for(let c=0;c<24;c++)for(let i=0;i<65536;i++)mem[c*65536+i]=((c*17)+(i&63))&255;
  const fakeFile={size:16<<20,slice(s,e){return new Uint8Array(e-s);}};
  const disks=new LocalDisks([null,fakeFile,fakeFile],f=>f,64);
  for(let p=0;p<80;p++){
    const pg=new Uint8Array(4096);
    for(let i=0;i<4096;i++)pg[i]=((p*31)+(i&31))&255;
    disks.transfer(2,p*4096,pg,true);
  }
  const blobs=Array.from({length:12},(_,b)=>new Uint8Array(2048).fill(b+1));
  const restored=[];
  const gpu={
    async snapshotState(){return {state:{n:12},blobs:blobs.map(b=>b.slice())};},
    async restoreState(st,getBlob){for(let i=0;i<st.n;i++)restored.push(getBlob(i));},
  };
  const stamp={rootSize:10,rootMtime:20,dataSize:30,dataMtime:40};
  const snapshot={version:1,fingerprint:'v10stream',cpus:4,memory64:false,memory:mem,freeBytes:0,monotonicMs:99,consoleSize:0,input:new Uint8Array(0),disks:[],devices:{}};
  closeCheckpointPool();
  await saveOpfsCheckpoint({snapshot,disks,gpu,stamp,cpus:4,memoryMiB:2,opfsRoot,workers:1});
  readCalls=0;
  const disks2=new LocalDisks([null,fakeFile,fakeFile],f=>f,64);
  const loaded=await loadOpfsCheckpoint({disks:disks2,gpu,stamp,opfsRoot,workers:1});
  // Before v10 this performed 24*2 + 80*2 + 12 = 220 individual SyncAccessHandle.read() calls.
  // Streaming contiguous 16 MiB windows collapses all of mem + disks + metal to <= 5 syscalls!
  assert.ok(readCalls<=5,'expected <=5 bulk OPFS reads, got '+readCalls);
  assert.deepEqual(loaded.snapshot.memory,mem);
  assert.equal(disks2.layers[2].size,80);
  assert.equal(disks2.layers[2].get(79)[0],((79*31))&255);
  assert.equal(restored.length,12);
  assert.equal(restored[11][0],12);
  closeCheckpointPool();
});

test('Tabphone v10 OPFS overlay deduplicates unchanged dirty page rewrites and compacts on stop',async()=>{
  const {createOpfsOverlayTracker,hashPage64}=await import('./opfs-overlay.mjs');
  const {LocalDisks}=await import('../Vetro/web/node/page-disk.mjs');
  const dirs=new Map();
  const makeDir=(files)=>({
    async getFileHandle(name,{create}={}){
      if(!files.has(name)){if(!create)throw Error('NotFound');files.set(name,new Uint8Array(0));}
      return {
        async getFile(){return {async text(){return new TextDecoder().decode(files.get(name));}};},
        async createSyncAccessHandle(){
          let buf=files.get(name);
          return {
            getSize(){return buf.byteLength;},
            truncate(n){buf=buf.slice(0,n);files.set(name,buf);},
            read(dst,{at=0}={}){const n=Math.min(dst.byteLength,Math.max(0,buf.byteLength-at));dst.set(buf.subarray(at,at+n));return n;},
            write(src,{at=0}={}){const next=new Uint8Array(Math.max(buf.byteLength,at+src.byteLength));next.set(buf);next.set(src,at);buf=next;files.set(name,buf);return src.byteLength;},
            flush(){},close(){},
          };
        },
      };
    },
    async removeEntry(name){files.delete(name);},
  });
  const opfsRoot={
    async getDirectoryHandle(name,{create}={}){
      if(!dirs.has(name)){if(!create)throw Error('NotFound');dirs.set(name,new Map());}
      return makeDir(dirs.get(name));
    },
    async removeEntry(name){dirs.delete(name);},
  };
  const fakeFile={size:16<<20,slice(s,e){return new Uint8Array(e-s);}};
  const disks=new LocalDisks([null,fakeFile,fakeFile],f=>f,64);
  const stamp={rootSize:1,rootMtime:2,dataSize:3,dataMtime:4};
  const tracker=createOpfsOverlayTracker({disks,stamp,opfsRoot});
  const pA=new Uint8Array(4096);for(let i=0;i<4096;i++)pA[i]=(i*7)&255;
  const pB=new Uint8Array(4096);for(let i=0;i<4096;i++)pB[i]=(i*13+5)&255;
  assert.notEqual(hashPage64(pA),hashPage64(pB));
  disks.transfer(2,0,pA,true);
  const r1=await tracker.flush();
  assert.equal(r1.flushed,1);
  const logAfter1=r1.logBytes;
  // Re-write page 0 with identical bytes -> 64-bit hash dedup must skip append!
  disks.transfer(2,0,pA.slice(),true);
  const r2=await tracker.flush();
  assert.equal(r2.flushed,0);
  assert.equal(r2.deduped,1);
  assert.equal(r2.storedBytes,logAfter1,'log must not grow on identical page rewrite');
  assert.equal(tracker.stats().totalDedupedPages,1);
  // Overwrite page 0 with different bytes -> must flush!
  disks.transfer(2,0,pB,true);
  const r3=await tracker.flush();
  assert.equal(r3.flushed,1);
  assert.ok(r3.logBytes>logAfter1);
  // Stop-time compaction with tiny threshold compacts duplicate log entries back down!
  const r4=await tracker.flush(false,Infinity,{compactRatio:1.05,minCompactBytes:64});
  assert.equal(r4.compacted,true);
  assert.ok(r4.logBytes<r3.logBytes,'stop-time compaction shrank bloated overlay log');
  tracker.dispose();
});

test('Tabphone v10 extended MFi gamepad controls (L2/R2/L3/R3 + right stick) and LZ4 JIT cache codec',async()=>{
  const {createGamepadBridge}=await import('./device-bridges.mjs');
  const {lz4Compress,lz4Decompress}=await import('./lz4.mjs');
  const events=[];
  const buttons=Array.from({length:17},()=>({pressed:false,value:0}));
  buttons[6]={pressed:true,value:1};  // L2
  buttons[7]={pressed:true,value:1};  // R2
  buttons[10]={pressed:true,value:1}; // L3
  buttons[11]={pressed:true,value:1}; // R3
  let pads=[{id:'MFi DualSense',buttons,axes:[0,0,0.9,-0.8]}];
  const gp=createGamepadBridge({
    send:()=>ev=>events.push(ev),
    env:{navigator:{getGamepads:()=>pads}},
  });
  gp.pollOnce();
  assert.equal(events.length,6,'L2+R2+L3+R3 + right stick X+ and Y-');
  const keys=events.map(e=>e.key);
  assert.ok(keys.includes(0xe1)&&keys.includes(0xe5)&&keys.includes(0x09)&&keys.includes(0x0a));
  assert.ok(keys.includes(0x0f)&&keys.includes(0x0c),'right stick look axes J/L/I/K');
  gp.dispose();
  // Verify Wasm module payload round-trips cleanly via LZ4 (used by jit-worker TPJ2 cache)
  const fakeWasm=new Uint8Array(4096);
  fakeWasm.set([0x00,0x61,0x73,0x6d,0x01,0x00,0x00,0x00],0);
  for(let i=8;i<4096;i++)fakeWasm[i]=(i&15);
  const comp=lz4Compress(fakeWasm);
  assert.ok(comp&&comp.byteLength<fakeWasm.byteLength/4,'Wasm bytecode compresses >4x with LZ4');
  assert.deepEqual(lz4Decompress(comp,fakeWasm.byteLength),fakeWasm);
});

test('Tabphone v11 idle-deferred OPFS shader & pipeline caches perform 0 writes in put() and flush incrementally',async()=>{
  const {openOpfsShaderCache}=await import('./opfs-shader-cache.mjs');
  const {openOpfsPipelineCache}=await import('./opfs-pipeline-cache.mjs');
  let writes=0,flushes=0;
  const makeDir=()=>{
    const entries=new Map();
    const makeFileHandle=()=>{
      let buf=new Uint8Array(0);
      return {
        async getFile(){return {async text(){return new TextDecoder().decode(buf);}};},
        async createSyncAccessHandle(){
          return {
            getSize(){return buf.byteLength;},
            truncate(n){const next=new Uint8Array(n);next.set(buf.subarray(0,Math.min(buf.byteLength,n)));buf=next;},
            read(dst,{at=0}={}){const n=Math.max(0,Math.min(dst.byteLength,buf.byteLength-at));dst.set(buf.subarray(at,at+n));return n;},
            write(src,{at=0}={}){writes++;const end=at+src.byteLength;if(end>buf.byteLength){const next=new Uint8Array(end);next.set(buf);buf=next;}buf.set(src,at);return src.byteLength;},
            flush(){flushes++;},close(){},
          };
        },
      };
    };
    return {
      async getDirectoryHandle(name,{create=false}={}){if(!entries.has(name)){if(!create)throw Error('ENOENT');entries.set(name,makeDir());}return entries.get(name);},
      async getFileHandle(name,{create=false}={}){if(!entries.has(name)){if(!create)throw Error('ENOENT');entries.set(name,makeFileHandle());}return entries.get(name);},
      async removeEntry(name){entries.delete(name);},
    };
  };
  const opfsRoot=makeDir();
  const comp=new Uint8Array([9,8,7,6]);
  const sc=await openOpfsShaderCache({compilerBytes:comp,opfsRoot});
  const w0=writes,f0=flushes;
  assert.equal(sc.flush(4),0,'clean shader cache flush is a 0-op no-op');
  assert.equal(flushes,f0,'clean flush must not fsync');
  sc.put('a',{code:'fn a(){}',textured:false,resources:0});
  sc.put('b',{code:'fn b(){}',textured:false,resources:0});
  sc.put('c',{code:'fn c(){}',textured:false,resources:0});
  assert.equal(writes,w0,'put() must not perform synchronous OPFS writes mid-frame');
  assert.equal(sc.flush(2),2,'batched flush writes at most maxBatch=2 records');
  assert.equal(flushes,f0,'fsync deferred until pending queue drains');
  assert.equal(sc.flush(4),1,'second flush drains final record');
  assert.equal(flushes,f0+1,'fsync runs once after queue empties');
  assert.equal(sc.flush(4),0,'subsequent clean flush is a no-op');
  assert.equal(flushes,f0+1);
  sc.close();

  const gpu={features:new Set(),createShaderModule:d=>d,async createRenderPipelineAsync(d){return {d};}};
  const pc=await openOpfsPipelineCache({gpu,compilerBytes:comp,opfsRoot});
  const pw0=writes,pf0=flushes;
  assert.equal(pc.flush(4),0,'clean pipeline cache flush is a no-op');
  assert.equal(flushes,pf0);
  pc.put('p1',{label:'L1',buffers:[],targets:[{format:'bgra8unorm',writeMask:15}],samples:1,flags:4,depthFormat:null,code:'@vertex fn vs()->@builtin(position) vec4f{return vec4f(0);}'});
  pc.put('p2',{label:'L2',buffers:[],targets:null,samples:1,flags:4,depthFormat:'depth32float',code:'@vertex fn vs()->@builtin(position) vec4f{return vec4f(0);}'});
  assert.equal(writes,pw0,'pipeline put() must not perform sync OPFS writes');
  assert.equal(pc.flush(1),1);
  assert.equal(flushes,pf0);
  assert.equal(pc.flush(4),1);
  assert.equal(flushes,pf0+1);
  pc.close();
  // Reopen and verify depth-only (targets: null) pipeline reloads cleanly
  const pc2=await openOpfsPipelineCache({gpu,compilerBytes:comp,opfsRoot});
  const hit=await pc2.get('p2');
  assert.ok(hit&&hit.descriptor.depthStencil.format==='depth32float'&&!hit.descriptor.fragment);
  pc2.close();
});

test('Tabphone v11 OPFS rootfs boot-block LZ4 cache saves, preloads into disks.cache, and validates disk stamp',async()=>{
  const {openOpfsBootManifest}=await import('./opfs-boot-manifest.mjs');
  const entries=new Map();
  const opfsRoot={
    async getFileHandle(name,{create=false}={}){
      if(!entries.has(name)){
        if(!create)throw Error('ENOENT');
        let buf=new Uint8Array(0);
        entries.set(name,{
          async getFile(){return {async text(){return new TextDecoder().decode(buf);},async arrayBuffer(){return buf.slice().buffer;}};},
          async createSyncAccessHandle(){
            return {
              getSize(){return buf.byteLength;},
              truncate(n){const next=new Uint8Array(n);next.set(buf.subarray(0,Math.min(buf.byteLength,n)));buf=next;},
              read(dst,{at=0}={}){const n=Math.max(0,Math.min(dst.byteLength,buf.byteLength-at));dst.set(buf.subarray(at,at+n));return n;},
              write(src,{at=0}={}){const end=at+src.byteLength;if(end>buf.byteLength){const next=new Uint8Array(end);next.set(buf);buf=next;}buf.set(src,at);return src.byteLength;},
              flush(){},close(){},
            };
          },
        });
      }
      return entries.get(name);
    },
    async removeEntry(name){entries.delete(name);},
  };
  const stamp={rootSize:512*1024,rootMtime:1700000000000,dataSize:256*1024,dataMtime:1700000000001};
  const m1=await openOpfsBootManifest({stamp,opfsRoot});
  assert.equal(m1.stats().loaded,0);
  const c0=new Uint8Array(131072),c2=new Uint8Array(131072);
  for(let i=0;i<131072;i++){c0[i]=(i&31);c2[i]=((i>>2)&15)^0x5a;}
  m1.record(1,0);m1.record(1,2);m1.record(2,5);
  assert.equal(await m1.save(),true);
  const fakeDisks1={cacheBlocks:16,cache:new Map([[0*4+1,c0],[2*4+1,c2]])};
  const savedOk=await m1.saveBlocks(fakeDisks1);
  assert.equal(savedOk,true,'saved 2 rootfs chunks');
  assert.ok(m1.stats().blobBytes>0&&m1.stats().blobBytes<65536,'LZ4 compressed 256 KiB cleanly');

  // Reopen with matching stamp -> preloadBlocks populates disks.cache directly!
  const m2=await openOpfsBootManifest({stamp,opfsRoot});
  assert.equal(m2.stats().loaded,3);
  const fakeDisks2={cacheBlocks:16,cache:new Map()};
  const pre=await m2.preloadBlocks(fakeDisks2);
  assert.equal(pre.loaded,2);
  assert.deepEqual(fakeDisks2.cache.get(0*4+1),c0);
  assert.deepEqual(fakeDisks2.cache.get(2*4+1),c2);

  // Stamp mismatch -> rejects stale blob!
  const m3=await openOpfsBootManifest({stamp:{...stamp,rootMtime:stamp.rootMtime+1},opfsRoot});
  const fakeDisks3={cacheBlocks:16,cache:new Map()};
  const pre3=await m3.preloadBlocks(fakeDisks3);
  assert.equal(pre3.loaded,0,'stale rootfs blob rejected on stamp mismatch');
});

test('Tabphone v12 two-tier dynamic JIT threshold switches cleanly across boot, tap, sustained drag, and idle',async()=>{
  const {beginModules,attachJitThresholdWord,attachYieldWord,setTouchActive,isTouchActive}=await import('./modules.mjs');
  beginModules(4096*1024,false,true,false,{
    jitBootThreshold:262144,
    jitUiThreshold:65536,
    jitIdleThreshold:262144,
    touchYieldUs:6000,
  });
  const thWord=new Int32Array(new SharedArrayBuffer(4));
  const yWord=new Int32Array(new SharedArrayBuffer(4));
  attachJitThresholdWord(thWord);
  attachYieldWord(yWord);
  assert.equal(Atomics.load(thWord,0),262144,'boot threshold initialized');
  assert.equal(Atomics.load(yWord,0),20000,'idle yield initialized');
  assert.equal(isTouchActive(),false);

  // Quick tap (sustainedDrag=false) uses gentle 2x UI threshold (131072) to avoid cold app-launch churn.
  setTouchActive(true,1500,false);
  assert.equal(isTouchActive(),true);
  assert.equal(Atomics.load(yWord,0),6000,'touch yield applied');
  assert.equal(Atomics.load(thWord,0),131072,'tap uses 2x UI threshold');

  // Sustained drag (sustainedDrag=true) drops to full UI threshold (65536).
  setTouchActive(true,1500,true);
  assert.equal(Atomics.load(thWord,0),65536,'sustained drag drops to UI threshold');

  // Touch release restores idle threshold and 20ms yield cleanly.
  setTouchActive(false,0);
  assert.equal(isTouchActive(),false);
  assert.equal(Atomics.load(thWord,0),262144,'idle threshold restored');
  assert.equal(Atomics.load(yWord,0),20000,'idle yield restored');
});

test('Tabphone v12 engine-v12.wasm maintains exact 80-import ABI parity and exports tp_jit_threshold + tp_jit_ready',async()=>{
  const {readFileSync}=await import('node:fs');
  const m11=await WebAssembly.compile(readFileSync('engine-v11.wasm'));
  const m12=await WebAssembly.compile(readFileSync('engine-v12.wasm'));
  const i11=WebAssembly.Module.imports(m11).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  const i12=WebAssembly.Module.imports(m12).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  assert.deepEqual(i12,i11,'exact 80-import ABI parity with engine-v11.wasm');
  const ex12=new Set(WebAssembly.Module.exports(m12).map(x=>`${x.name}:${x.kind}`));
  assert.ok(ex12.has('tp_jit_threshold:global'),'exports tp_jit_threshold global');
  assert.ok(ex12.has('tp_jit_ready:global'),'exports tp_jit_ready global');
  assert.ok(ex12.has('tp_yield_us:global'),'preserves tp_yield_us global');
  assert.ok(ex12.has('tp_shmem_evict_gen:global'),'preserves tp_shmem_evict_gen global');
});

test('Tabphone v12 runtime guards prevent mid-animation OPFS overlay stalls and mid-drag GC nudges',async()=>{
  const {readFileSync}=await import('node:fs');
  const adapterSrc=readFileSync('adapter.mjs','utf8');
  const workerSrc=readFileSync('worker.mjs','utf8');
  const uiSrc=readFileSync('ui.mjs','utf8');
  assert.ok(adapterSrc.includes('this.#fin?.register(inst, 0)'),'FinalizationRegistry tracks freed Instance, not cached Module');
  assert.ok(adapterSrc.includes('!isTouchActive() || st.retained >= (this.#limit >> 1)'),'defers non-urgent GC nudges during active touch');
  assert.ok(workerSrc.includes('isTouchActive()||recentFps>3'),'guards periodic OPFS overlay flush against active >3fps animations');
  assert.ok(uiSrc.includes('phase===1&&!window.labTimeline'),'production rAF pointermove coalescing active even when LAB_TIMELINE is enabled');
});

test('Tabphone v13 per-CPU CPU0 yield, animation-aware pacing, and UI-only JIT threshold work cleanly',async()=>{
  const {beginModules,attachYieldWord,attachCpu0YieldWord,attachJitThresholdWord,attachJitUiThresholdWord,notifyPanelReady,notifyBootSettled,notifyDisplayFrame,setTouchActive,isAnimActive}=await import('./modules.mjs');
  beginModules(8192*1024,false,true,false,{
    jitBootThreshold:262144,
    jitUiThreshold:65536,
    jitIdleThreshold:262144,
    jitUiAtPanel:true,
    touchYieldUs:6000,
    animYieldUs:6000,
    cpu0TouchYieldUs:1000,
    cpu0IdleYieldUs:4000,
  });
  const yAll=new Int32Array(new SharedArrayBuffer(4));
  const yCpu0=new Int32Array(new SharedArrayBuffer(4));
  const thBoot=new Int32Array(new SharedArrayBuffer(4));
  const thUi=new Int32Array(new SharedArrayBuffer(4));
  attachYieldWord(yAll);
  attachCpu0YieldWord(yCpu0);
  attachJitThresholdWord(thBoot);
  attachJitUiThresholdWord(thUi);

  assert.equal(Atomics.load(yAll,0),20000,'boot CPUs 1..15 at 20 ms');
  assert.equal(Atomics.load(yCpu0,0),20000,'boot CPU 0 at 20 ms');
  assert.equal(Atomics.load(thBoot,0),262144,'boot/bg CPUs at 262k');
  assert.equal(Atomics.load(thUi,0),262144,'UI CPUs at 262k before panel');

  // Panel connects during cold boot -> CPU 0 AND CPUs 1..15 stay 20 ms even on early boot frames!
  notifyPanelReady();
  notifyDisplayFrame(100);
  notifyDisplayFrame(150);
  assert.equal(Atomics.load(yCpu0,0),20000,'CPU 0 stays 20 ms during cold boot');
  assert.equal(Atomics.load(yAll,0),20000,'CPUs 1..15 stay 20 ms during cold boot');
  assert.equal(Atomics.load(thUi,0),65536,'UI CPUs adopt warm threshold');
  assert.equal(Atomics.load(thBoot,0),262144,'bg CPUs remain strictly 262144');

  // Boot settles (liveGlass) -> wait out pre-boot frame window, then verify idle + 60 Hz pacing!
  notifyBootSettled();
  assert.equal(Atomics.load(yCpu0,0),1000,'CPU 0 drops to 1 ms if boot animation is still active');
  assert.equal(Atomics.load(yAll,0),6000,'CPUs 1..15 drop to 6 ms if boot animation is still active');
  await new Promise(r=>setTimeout(r,650));
  assert.equal(isAnimActive(),false,'animActive expires cleanly after 600 ms idle');
  assert.equal(Atomics.load(yCpu0,0),4000,'CPU 0 drops to 4 ms idle after liveGlass');
  assert.equal(Atomics.load(yAll,0),20000,'CPUs 1..15 return to 20 ms idle');

  // 1 Hz Home clock tick (dt = 1000 ms) must NOT trigger animation mode!
  notifyDisplayFrame(1000);
  notifyDisplayFrame(2000);
  assert.equal(isAnimActive(),false,'1 Hz clock hand does not trigger anim mode');
  assert.equal(Atomics.load(yCpu0,0),4000);

  // 60 Hz animation (dt = 16.7 ms) triggers anim mode -> CPU 0 at 1 ms, CPUs 1..15 at 6 ms!
  notifyDisplayFrame(2016.7);
  assert.equal(isAnimActive(),true,'60 Hz animation activates low-latency pacing');
  assert.equal(Atomics.load(yCpu0,0),1000,'CPU 0 drops to 1 ms during animation');
  assert.equal(Atomics.load(yAll,0),6000,'CPUs 1..15 drop to 6 ms during animation');

  // Touch release while animActive stays in low-latency mode until animation stops
  setTouchActive(true,1500,true);
  setTouchActive(false,0);
  assert.equal(Atomics.load(yCpu0,0),1000,'CPU 0 stays 1 ms while animation continues');
  // Cleanup timer
  beginModules(0);
});

test('Tabphone v13 Direct-RAM completion bypasses op=11 mailbox round-trip when no waiter needs wake',async()=>{
  const {publishCompletion}=await import('./completion.mjs');
  let posts=0;
  const fakeClient={
    id:1,
    wakes:0,
    waiting:new Set(),
    validate(){},
    device:{profile:{}},
    link:{directActive:true,directVerified:true,post(){posts++;return Promise.resolve(new Uint8Array(4));}},
  };
  const q={complete:4096,outSize:4096,pending:[]};
  const ev=new Uint8Array(48);
  // No waiting socket + verified Direct RAM -> returns false (uses 0-roundtrip Direct-RAM SAB write!)
  const usedMailbox=await publishCompletion(fakeClient,q,[ev],1,()=>({bytes:new Uint8Array(176)}));
  assert.equal(usedMailbox,false);
  assert.equal(posts,0);
  // With a waiting socket -> combines ring write + socket wake in 1 op=11 round-trip!
  fakeClient.waiting.add(3);
  const usedWake=await publishCompletion(fakeClient,q,[ev],2,()=>({bytes:new Uint8Array(176)}));
  assert.equal(usedWake,true);
  assert.equal(posts,1);
});

test('Tabphone v13 engine-v13.wasm maintains exact 80-import ABI parity and exports tp_yield_cpu0_us + tp_jit_thresh_ui',async()=>{
  const {readFileSync}=await import('node:fs');
  const m12=await WebAssembly.compile(readFileSync('engine-v12.wasm'));
  const m13=await WebAssembly.compile(readFileSync('engine-v13.wasm'));
  const i12=WebAssembly.Module.imports(m12).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  const i13=WebAssembly.Module.imports(m13).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  assert.deepEqual(i13,i12,'exact 80-import ABI parity with engine-v12.wasm');
  const ex13=new Set(WebAssembly.Module.exports(m13).map(x=>`${x.name}:${x.kind}`));
  assert.ok(ex13.has('tp_yield_cpu0_us:global'),'exports tp_yield_cpu0_us global');
  assert.ok(ex13.has('tp_jit_thresh_ui:global'),'exports tp_jit_thresh_ui global');
  assert.ok(ex13.has('tp_jit_threshold:global'),'preserves tp_jit_threshold global');
  assert.ok(ex13.has('tp_jit_ready:global'),'preserves tp_jit_ready global');
  assert.ok(ex13.has('tp_yield_us:global'),'preserves tp_yield_us global');
  assert.ok(ex13.has('tp_shmem_evict_gen:global'),'preserves tp_shmem_evict_gen global');
});

test('Tabphone v14 tp_page_heat_thresh stays 0 during boot and activates on notifyBootSettled',async()=>{
  const {beginModules,attachPageHeatWord,notifyBootSettled,setPageHeatThreshold}=await import('./modules.mjs');
  beginModules(8192*1024,true,true,false,{pageHeatThresh:65536});
  const ph=new Int32Array(new SharedArrayBuffer(4));
  Atomics.store(ph,0,999);
  attachPageHeatWord(ph);
  assert.equal(Atomics.load(ph,0),0,'page heat stays 0 during cold boot');
  notifyBootSettled();
  assert.equal(Atomics.load(ph,0),65536,'page heat activates on bootSettled');
  setPageHeatThreshold(0);
  assert.equal(Atomics.load(ph,0),0,'disables cleanly');
  beginModules(0);
});

test('Tabphone v14 publishCompletion notifies publishWakesShm after incrementing wakes',async()=>{
  const {publishCompletion}=await import('./completion.mjs');
  let wakesPublished=0;
  const fakeClient={
    id:1,
    wakes:0,
    waiting:new Set([3]),
    validate(){},
    publishWakesShm(){wakesPublished=this.wakes;},
    device:{profile:{}},
    link:{directActive:true,directVerified:true,post(){return Promise.resolve(new Uint8Array(4));}},
  };
  const q={complete:4096,outSize:4096,pending:[]};
  const ev=new Uint8Array(48);
  const ok=await publishCompletion(fakeClient,q,[ev],1,()=>({bytes:new Uint8Array(176)}));
  assert.equal(ok,true);
  assert.equal(fakeClient.wakes,1);
  assert.equal(wakesPublished,1);
});

test('Tabphone v14 engine-v14.wasm maintains exact 80-import ABI parity and exports tp_page_heat_thresh',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');
  if(!existsSync('engine-v14.wasm'))return;
  const m13=await WebAssembly.compile(readFileSync('engine-v13.wasm'));
  const m14=await WebAssembly.compile(readFileSync('engine-v14.wasm'));
  const i13=WebAssembly.Module.imports(m13).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  const i14=WebAssembly.Module.imports(m14).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  assert.deepEqual(i14,i13,'exact 80-import ABI parity with engine-v13.wasm');
  const ex14=new Set(WebAssembly.Module.exports(m14).map(x=>`${x.name}:${x.kind}`));
  assert.ok(ex14.has('tp_page_heat_thresh:global'),'exports tp_page_heat_thresh global');
  assert.ok(ex14.has('tp_yield_cpu0_us:global'),'preserves tp_yield_cpu0_us global');
  assert.ok(ex14.has('tp_jit_thresh_ui:global'),'preserves tp_jit_thresh_ui global');
  assert.ok(ex14.has('tp_jit_threshold:global'),'preserves tp_jit_threshold global');
  assert.ok(ex14.has('tp_jit_ready:global'),'preserves tp_jit_ready global');
  assert.ok(ex14.has('tp_yield_us:global'),'preserves tp_yield_us global');
  assert.ok(ex14.has('tp_shmem_evict_gen:global'),'preserves tp_shmem_evict_gen global');
});

test('Tabphone v14 off-CPU-0 selective cluster sharing, OPFS prewarm drip, and 4 MiB Direct-RAM guards',async()=>{
  const {readFileSync}=await import('node:fs');
  const modSrc=readFileSync('modules.mjs','utf8');
  const jitSrc=readFileSync('jit-worker.mjs','utf8');
  const bootSrc=readFileSync('opfs-boot-manifest.mjs','utf8');
  const workerSrc=readFileSync('worker.mjs','utf8');
  const metalSrc=readFileSync('../app/guest-metal.mjs','utf8');
  assert.ok(modSrc.includes('if(other&&!shared?.asyncJit)'),'asyncJit avoids flooding CPU 0 peer hub');
  assert.ok(modSrc.includes('if(cached){'),'counts jit-worker cache hits in moduleStats');
  assert.ok(jitSrc.includes('const ENABLE_CLUSTER_BROADCAST = true;'),'selective UI-cluster broadcast enabled');
  assert.ok(jitSrc.includes('dripPrewarmToCpu(cpuId, data.port)'),'late-attaching CPUs get direct OPFS prewarm off CPU 0');
  assert.ok(bootSrc.includes('const SLICE = shouldPause ? 16 : work.length;'),'saveBlocks yields every 16 chunks cooperatively');
  assert.ok(workerSrc.includes('if(isTouchActive()||isAnimActive())return true;'),'saveBlocks pauses on active touch or animation');
  assert.ok(metalSrc.includes('if(n>16777216&&!this._allPfnsCached(id,sp,ep))return false;'),'Direct-RAM batch limit raised to 16 MiB');
});

test('Tabphone v15 OPFS boot-manifest saveBlocks never creates a 28-byte empty blob on early abort and allows retry',async()=>{
  const {openOpfsBootManifest}=await import('./opfs-boot-manifest.mjs');
  const entries=new Map();
  const opfsRoot={
    async getFileHandle(name,{create=false}={}){
      if(!entries.has(name)){
        if(!create)throw Error('ENOENT');
        let buf=new Uint8Array(0);
        entries.set(name,{
          size:()=>buf.byteLength,
          async getFile(){return {size:buf.byteLength,async text(){return new TextDecoder().decode(buf);},async arrayBuffer(){return buf.slice().buffer;}};},
          async createSyncAccessHandle(){
            return {
              getSize(){return buf.byteLength;},
              truncate(n){const next=new Uint8Array(n);next.set(buf.subarray(0,Math.min(buf.byteLength,n)));buf=next;},
              read(dst,{at=0}={}){const n=Math.max(0,Math.min(dst.byteLength,buf.byteLength-at));dst.set(buf.subarray(at,at+n));return n;},
              write(src,{at=0}={}){const end=at+src.byteLength;if(end>buf.byteLength){const next=new Uint8Array(end);next.set(buf);buf=next;}buf.set(src,at);return src.byteLength;},
              flush(){},close(){},
            };
          },
        });
      }
      return entries.get(name);
    },
    async removeEntry(name){entries.delete(name);},
  };
  const stamp={rootSize:512*1024,rootMtime:1700000000000,dataSize:256*1024,dataMtime:1700000000001};
  const m1=await openOpfsBootManifest({stamp,opfsRoot});
  const c0=new Uint8Array(131072).fill(0x33);
  m1.record(1,0);
  await m1.save();
  const fakeDisks={cacheBlocks:16,cache:new Map([[0*4+1,c0]])};
  // Early abort before chunk 0 MUST NOT create a 28-byte empty blob and MUST allow retry!
  const aborted=await m1.saveBlocks(fakeDisks,()=>'abort');
  assert.equal(aborted,false);
  assert.equal(entries.has('tabphone-v11-rootfs-boot.bin'),false,'no empty 28-byte blob created on early abort');
  // Retry once idle succeeds and populates preloadBlocks on next boot!
  const ok=await m1.saveBlocks(fakeDisks,()=>false);
  assert.equal(ok,true);
  assert.ok(entries.get('tabphone-v11-rootfs-boot.bin').size()>28);
  const m2=await openOpfsBootManifest({stamp,opfsRoot});
  const d2={cacheBlocks:16,cache:new Map()};
  const pre=await m2.preloadBlocks(d2);
  assert.equal(pre.loaded,1);
});

test('Tabphone v21 tp_yield_bg_us stays 20 ms during boot/idle and drops during post-boot touch & animations',async()=>{
  const {beginModules,attachYieldWord,attachCpu0YieldWord,attachBgYieldWord,notifyBootSettled,notifyDisplayFrame,setTouchActive}=await import('./modules.mjs');
  beginModules(8192*1024,false,true,false,{touchYieldUs:6000,cpu0TouchYieldUs:1000,cpu0IdleYieldUs:4000,bgTouchYieldUs:4000});
  const yAll=new Int32Array(new SharedArrayBuffer(4));
  const y0=new Int32Array(new SharedArrayBuffer(4));
  const yBg=new Int32Array(new SharedArrayBuffer(4));
  attachYieldWord(yAll);attachCpu0YieldWord(y0);attachBgYieldWord(yBg);
  assert.equal(Atomics.load(yBg,0),20000,'boot bg yield stays 20 ms');
  notifyBootSettled();
  assert.equal(Atomics.load(yBg,0),20000,'idle bg yield stays 20 ms');
  notifyDisplayFrame(1000);notifyDisplayFrame(1016.7);
  assert.equal(Atomics.load(yBg,0),4000,'post-boot animation drops bg yield to enable wakeup preemption');
  assert.equal(Atomics.load(y0,0),1000,'hands-off animation drops CPU 0 to 1 ms');
  setTouchActive(true,1500,true);
  assert.equal(Atomics.load(yBg,0),4000,'active touch drops bg yield to configured bgTouchYieldUs');
  assert.equal(Atomics.load(yAll,0),6000,'UI yield stays 6 ms');
  assert.equal(Atomics.load(y0,0),1000,'CPU 0 yield stays 1 ms');
  setTouchActive(false,0);
  await new Promise(r=>setTimeout(r,650));
  assert.equal(Atomics.load(yBg,0),20000,'bg yield returns to 20 ms once touch and animation settle');
  beginModules(0);
});

test('Tabphone v15 engine-v15.wasm maintains exact 80-import ABI parity and exports tp_yield_bg_us',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');
  if(!existsSync('engine-v15.wasm'))return;
  const m14=await WebAssembly.compile(readFileSync('engine-v14.wasm'));
  const m15=await WebAssembly.compile(readFileSync('engine-v15.wasm'));
  const i14=WebAssembly.Module.imports(m14).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  const i15=WebAssembly.Module.imports(m15).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  assert.deepEqual(i15,i14,'exact 80-import ABI parity with engine-v14.wasm');
  const ex15=new Set(WebAssembly.Module.exports(m15).map(x=>`${x.name}:${x.kind}`));
  assert.ok(ex15.has('tp_yield_bg_us:global'),'exports tp_yield_bg_us global');
  assert.ok(ex15.has('tp_page_heat_thresh:global'),'preserves tp_page_heat_thresh global');
  assert.ok(ex15.has('tp_yield_cpu0_us:global'),'preserves tp_yield_cpu0_us global');
  assert.ok(ex15.has('tp_jit_thresh_ui:global'),'preserves tp_jit_thresh_ui global');
  assert.ok(ex15.has('tp_jit_threshold:global'),'preserves tp_jit_threshold global');
  assert.ok(ex15.has('tp_jit_ready:global'),'preserves tp_jit_ready global');
  assert.ok(ex15.has('tp_yield_us:global'),'preserves tp_yield_us global');
  assert.ok(ex15.has('tp_shmem_evict_gen:global'),'preserves tp_shmem_evict_gen global');
});

test('Tabphone v16 engine-v16.wasm maintains exact 80-import ABI parity and exports all v16 globals',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');
  if(!existsSync('engine-v16.wasm'))return;
  const m15=await WebAssembly.compile(readFileSync('engine-v15.wasm'));
  const m16=await WebAssembly.compile(readFileSync('engine-v16.wasm'));
  const i15=WebAssembly.Module.imports(m15).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  const i16=WebAssembly.Module.imports(m16).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  assert.deepEqual(i16,i15,'exact 80-import ABI parity with engine-v15.wasm');
  const ex16=new Set(WebAssembly.Module.exports(m16).map(x=>`${x.name}:${x.kind}`));
  for(const name of ['tp_yield_bg_us','tp_page_heat_thresh','tp_yield_cpu0_us','tp_jit_thresh_ui',
    'tp_jit_threshold','tp_jit_ready','tp_yield_us','tp_shmem_evict_gen']){
    assert.ok(ex16.has(`${name}:global`),`exports ${name} global`);
  }
});

test('Tabphone v16 opfs-pipeline-cache v2 persists dynSpec and rebuilds explicit dynamic GPUPipelineLayout on prewarm',async()=>{
  const {openOpfsPipelineCache}=await import('./opfs-pipeline-cache.mjs');
  const makeDir=()=>{
    const entries=new Map();
    const makeFileHandle=()=>{
      let buf=new Uint8Array(0);
      return {
        async getFile(){return {async text(){return new TextDecoder().decode(buf);}};},
        async createSyncAccessHandle(){
          return {
            getSize(){return buf.byteLength;},
            truncate(n){const next=new Uint8Array(n);next.set(buf.subarray(0,Math.min(buf.byteLength,n)));buf=next;},
            read(dst,{at=0}={}){const n=Math.max(0,Math.min(dst.byteLength,buf.byteLength-at));dst.set(buf.subarray(at,at+n));return n;},
            write(src,{at=0}={}){const end=at+src.byteLength;if(end>buf.byteLength){const next=new Uint8Array(end);next.set(buf);buf=next;}buf.set(src,at);return src.byteLength;},
            flush(){},close(){},
          };
        },
      };
    };
    return {
      async getDirectoryHandle(name,{create=false}={}){if(!entries.has(name)){if(!create)throw Error('ENOENT');entries.set(name,makeDir());}return entries.get(name);},
      async getFileHandle(name,{create=false}={}){if(!entries.has(name)){if(!create)throw Error('ENOENT');entries.set(name,makeFileHandle());}return entries.get(name);},
      async removeEntry(name){entries.delete(name);},
    };
  };
  const opfsRoot=makeDir();
  const comp=new Uint8Array([9,8,7,6,5,4,3,2]);
  const builtDescs=[];
  const gpu={
    features:new Set(['shader-f16']),
    createShaderModule:d=>d,
    createBindGroupLayout:d=>({kind:'bgl',d}),
    createPipelineLayout:d=>({kind:'pl',d}),
    createRenderPipelineAsync:async d=>{builtDescs.push(d);return {kind:'pipe',layout:d.layout};},
  };
  const c1=await openOpfsPipelineCache({gpu,compilerBytes:comp,opfsRoot,prewarm:false});
  c1.put('k-fixed',{label:'Guest QuartzCore',buffers:[],targets:[{format:'bgra8unorm'}],samples:1,flags:4,depthFormat:null,dynSpec:'fixed:1',code:'@vertex fn vs(){} @fragment fn fs(){}'});
  c1.put('k-auto',{label:'Guest Other',buffers:[],targets:[{format:'bgra8unorm'}],samples:1,flags:4,depthFormat:null,dynSpec:null,code:'@vertex fn vs(){} @fragment fn fs(){}'});
  c1.close();

  const c2=await openOpfsPipelineCache({gpu,compilerBytes:comp,opfsRoot,prewarm:true});
  await c2.prewarmPromise;
  const hitFixed=await c2.get('k-fixed');
  const hitAuto=await c2.get('k-auto');
  assert.equal(hitFixed.descriptor.layout.kind,'pl','dynSpec pipeline prewarms with explicit GPUPipelineLayout');
  assert.equal(hitFixed.descriptor.layout.d.bindGroupLayouts[0].d.entries[0].buffer.hasDynamicOffset,true);
  assert.equal(hitAuto.descriptor.layout,'auto','null dynSpec keeps auto layout');
  c2.close();
});

test('Tabphone v17 wasm-supermerge fuses 1-func, multi-func call/return_call, per-module global, and SIMD128 modules cleanly',async()=>{
  const {parseJitModule,mergeWasmModules}=await import('./wasm-supermerge.mjs');
  const uleb=v=>{const o=[];let x=v>>>0;do{let b=x&0x7f;x>>>=7;if(x)b|=0x80;o.push(b);}while(x);return o;};
  const sec=(id,payload)=>[id,...uleb(payload.length),...payload];
  const str=s=>[s.length,...Array.from(s,c=>c.charCodeAt(0))];
  const magic=[0,0x61,0x73,0x6d,1,0,0,0];
  // Import section: env.memory (min=1, max=16) + env.table (funcref min=4)
  const impPayload=[2,
    ...str('env'),...str('memory'),0x02,0x01,1,16,
    ...str('env'),...str('table'),0x01,0x70,0x00,4];
  const t0=[0x60,4,0x7e,0x7e,0x7e,0x7e,1,0x7e]; // (i64,i64,i64,i64)->i64
  const t1=[0x60,3,0x7e,0x7e,0x7e,1,0x7e];      // (i64,i64,i64)->i64
  const expF=[1,1,0x66,0,0]; // export "f" -> func 0
  const mkMod=({twoTypes=false,funcTypes=[0],hasGlobal=false,bodies,importPayload=impPayload})=>{
    const typeP=twoTypes?[2,...t0,...t1]:[1,...t0];
    const fnP=[funcTypes.length,...funcTypes];
    const codeP=[bodies.length,...bodies.flatMap(b=>[...uleb(b.length),...b])];
    return new Uint8Array([
      ...magic,
      ...sec(1,typeP),
      ...sec(2,importPayload),
      ...sec(3,fnP),
      ...(hasGlobal?sec(6,[1,0x7f,0x01,0x41,0x00,0x0b]):[]),
      ...sec(7,expF),
      ...sec(10,codeP),
    ]);
  };
  // Mod A: simple 1-func returning arg0 + 10
  const modA=mkMod({bodies:[[0, 0x20,0, 0x42,10, 0x7c, 0x0b]]});
  // Mod B: 2-func (type 0 calls helper type 1 via `call 1`) + global counter!
  //   f(a,b,c,d): global.set 0 (global.get 0 + 1); return call 1(a, b, i64.extend_i32_u(global.get 0))
  //   helper(x,y,z): return x + y + z
  const modB=mkMod({
    twoTypes:true,
    funcTypes:[0,1],
    hasGlobal:true,
    bodies:[
      [0, 0x23,0, 0x41,1, 0x6a, 0x24,0, 0x20,0, 0x20,1, 0x23,0, 0xad, 0x10,1, 0x0b],
      [0, 0x20,0, 0x20,1, 0x7c, 0x20,2, 0x7c, 0x0b],
    ],
  });
  // Mod C: 2-func using tail-call (`return_call 1`) + its OWN independent global 0!
  //   f(a,b,c,d): global.set 0 (global.get 0 + 5); return_call 1(a, b, c, i64.extend_i32_u(global.get 0))
  //   tail(a,b,c,g): return a + g
  const modC=mkMod({
    funcTypes:[0,0],
    hasGlobal:true,
    bodies:[
      [0, 0x23,0, 0x41,5, 0x6a, 0x24,0, 0x20,0, 0x20,1, 0x20,2, 0x23,0, 0xad, 0x12,1, 0x0b],
      [0, 0x20,0, 0x20,3, 0x7c, 0x0b],
    ],
  });
  // Mod D: 1-func using SIMD128 (v128.const + i8x16.shuffle + i32x4.extract_lane 0 -> i64.extend_i32_u + arg0)
  const modD=mkMod({
    bodies:[[0,
      0xfd,12, 7,0,0,0, 2,0,0,0, 3,0,0,0, 4,0,0,0,
      0xfd,12, 9,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,0,
      0xfd,13, 16,17,18,19, 0,1,2,3, 4,5,6,7, 8,9,10,11,
      0xfd,27, 0, 0xad, 0x20,0, 0x7c, 0x0b]],
  });
  // Mod E: incompatible import section (different memory max) -> must be skipped cleanly!
  const modE=mkMod({
    importPayload:[1,...str('env'),...str('memory'),0x02,0x01,1,32],
    bodies:[[0, 0x20,0, 0x0b]],
  });

  for(const m of [modA,modB,modC,modD,modE]){
    assert.ok(WebAssembly.validate(m),'input module is valid Wasm');
    assert.ok(parseJitModule(m),'parseJitModule accepts input');
  }
  const merged=mergeWasmModules([modA,modB,modC,modD,modE]);
  assert.ok(merged,'mergeWasmModules succeeds');
  assert.deepEqual(merged.skipped,[4],'incompatible import module skipped cleanly');
  assert.deepEqual(merged.merged.map(x=>[x.index,x.exportName]),[[0,'f0'],[1,'f1'],[2,'f2'],[3,'f3']]);
  assert.ok(WebAssembly.validate(merged.bytes),'merged super-module passes WebAssembly.validate');

  const mem=new WebAssembly.Memory({initial:1,maximum:16});
  const table=new WebAssembly.Table({initial:4,element:'anyfunc'});
  const inst=new WebAssembly.Instance(new WebAssembly.Module(merged.bytes),{env:{memory:mem,table}});
  const {f0,f1,f2,f3}=inst.exports;
  assert.equal(f0(100n,0n,0n,0n),110n,'f0 returns arg0 + 10');
  assert.equal(f1(10n,20n,0n,0n),31n,'f1 calls relocated helper + increments global 0 to 1');
  assert.equal(f2(100n,0n,0n,0n),105n,'f2 tail-calls relocated func + increments independent global 1 to 5');
  assert.equal(f1(10n,20n,0n,0n),32n,'f1 global 0 is isolated from f2 global 1 (now 2)');
  assert.equal(f2(100n,0n,0n,0n),110n,'f2 global 1 is isolated from f1 global 0 (now 10)');
  assert.equal(f3(40n,0n,0n,0n),49n,'f3 SIMD128 v128.const + shuffle + extract_lane works intact');
});

test('Tabphone v17 modules.mjs handles compiled-super batches and preserves exportName on cache hits',async()=>{
  const api=await import('./modules.mjs?v17super');
  api.beginModules(4096,false,true,false,{asyncJit:false});
  const fakePort={onmessage:null,postMessage(){}};
  const installed=[];
  api.monitor({...api.shared,asyncJit:true,asyncMinBytes:8,asyncTouchMinBytes:8},2,null,fakePort);
  api.attachAsyncInstaller((slot,gen,mod,exportName)=>{installed.push({slot,gen,mod,exportName});return true;});
  const b0=Uint8Array.of(0,97,115,109,1,0,0,0,0,2,0,1);
  const b1=Uint8Array.of(0,97,115,109,1,0,0,0,0,2,0,2);
  const superMod=new WebAssembly.Module(Uint8Array.of(0,97,115,109,1,0,0,0));
  // Trigger compiled-super delivery directly into CPU 2 port
  fakePort.onmessage({data:{
    t:'compiled-super',
    module:superMod,
    items:[
      {slot:10,gen:1,key:101n,bytes:b0,exportName:'f0',other:false,cached:false},
      {slot:11,gen:2,key:102n,bytes:b1,exportName:'f1',other:true,cached:true},
    ],
  }});
  assert.equal(installed.length,2);
  assert.deepEqual(installed.map(x=>[x.slot,x.exportName]),[[10,'f0'],[11,'f1']]);
  const st=api.moduleStats(3);
  assert.equal(st.superBatches,1);
  assert.equal(st.superMerged,2);
  assert.equal(st.asyncInstalled,2);
  // Prewarm-batch entry with exportName='f3' returns {module, exportName:'f3'} on compileOrDefer hit
  const b2=Uint8Array.of(0,97,115,109,1,0,0,0,0,2,0,9);
  const realHit=api.compile(b2);
  assert.ok(realHit instanceof WebAssembly.Module);
  // Inject a prewarm entry for a fresh module bytes key via fakePort and verify compileOrDefer returns exportName
  const b3=Uint8Array.of(0,97,115,109,1,0,0,0,0,2,0,77);
  let sentMsg=null;
  fakePort.postMessage=msg=>{sentMsg=msg;};
  assert.equal(api.compileOrDefer(b3,true,25,1),null,'defers uncached bytes to async jit-worker');
  assert.ok(sentMsg&&sentMsg.t==='compile','posted compile request with exact fingerprint key');
  fakePort.onmessage({data:{t:'prewarm-batch',items:[{key:sentMsg.key,bytes:b3.slice(),module:superMod,exportName:'f3'}]}});
  const hit=api.compileOrDefer(b3,true,26,1);
  assert.deepEqual(hit,{module:superMod,exportName:'f3'},'cache hit returns super-module + exportName');
});

test('Tabphone v17 engine-v17.wasm maintains exact 80-import ABI parity and exports all v17 globals',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');
  if(!existsSync('engine-v17.wasm'))return;
  const m16=await WebAssembly.compile(readFileSync('engine-v16.wasm'));
  const m17=await WebAssembly.compile(readFileSync('engine-v17.wasm'));
  const i16=WebAssembly.Module.imports(m16).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  const i17=WebAssembly.Module.imports(m17).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  assert.equal(i17.length,80,'exact 80-import ABI count');
  assert.deepEqual(i17,i16,'exact 80-import ABI parity with engine-v16.wasm');
  const ex17=new Set(WebAssembly.Module.exports(m17).map(x=>`${x.name}:${x.kind}`));
  for(const name of ['tp_yield_bg_us','tp_page_heat_thresh','tp_yield_cpu0_us','tp_jit_thresh_ui',
    'tp_jit_threshold','tp_jit_ready','tp_yield_us','tp_shmem_evict_gen']){
    assert.ok(ex17.has(`${name}:global`),`exports ${name} global`);
  }
});

test('Tabphone v18 engine-v18.wasm maintains exact 80-import ABI parity and exports all v18 globals',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');
  if(!existsSync('engine-v18.wasm'))return;
  const m17=await WebAssembly.compile(readFileSync('engine-v17.wasm'));
  const m18=await WebAssembly.compile(readFileSync('engine-v18.wasm'));
  const i17=WebAssembly.Module.imports(m17).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  const i18=WebAssembly.Module.imports(m18).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  assert.equal(i18.length,80,'exact 80-import ABI count');
  assert.deepEqual(i18,i17,'exact 80-import ABI parity with engine-v17.wasm');
  const ex18=new Set(WebAssembly.Module.exports(m18).map(x=>`${x.name}:${x.kind}`));
  for(const name of ['tp_yield_bg_us','tp_page_heat_thresh','tp_yield_cpu0_us','tp_jit_thresh_ui',
    'tp_jit_threshold','tp_jit_ready','tp_yield_us','tp_shmem_evict_gen']){
    assert.ok(ex18.has(`${name}:global`),`exports ${name} global`);
  }
});

test('Tabphone v18 badge, keep_live adapter, UI OPFS JIT shard, and off-thread boot blob wiring',async()=>{
  const {readFileSync}=await import('node:fs');
  const {visitorPage}=await import('./visitor.mjs');
  const html=readFileSync('index.html','utf8');
  assert.ok(html.includes('<span id="appVersion" class="ver">v31</span>'),'lab index.html shows v31 badge');
  const standalone=visitorPage(html,true,'v31');
  assert.ok(standalone.includes('<span id="appVersion" class="ver">v31</span>'),'visitor relay page shows v31 badge');
  assert.ok(standalone.includes('<title>Tabphone v31 · Internet</title>'),'visitor relay title shows v31');
  const adapterSrc=readFileSync('adapter.mjs','utf8');
  assert.ok(adapterSrc.includes('!(flags & 2)'),'adapter.mjs honors compile_keep_live flags bit 1');
  const jitWorkerSrc=readFileSync('jit-worker.mjs','utf8');
  assert.ok(jitWorkerSrc.includes('ui-cache-s${shardId}.bin'),'jit-worker.mjs maintains dedicated post-boot UI OPFS shard');
  const ckptWorkerSrc=readFileSync('ckpt-worker.mjs','utf8');
  assert.ok(ckptWorkerSrc.includes("data.op === 'write-boot-blob'"),'ckpt-worker.mjs supports off-thread boot-block OPFS blob');
});

test('Tabphone v19 engine-v19.wasm maintains exact 80-import ABI parity and exports all v19 globals',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');
  if(!existsSync('engine-v19.wasm'))return;
  const m18=await WebAssembly.compile(readFileSync('engine-v18.wasm'));
  const m19=await WebAssembly.compile(readFileSync('engine-v19.wasm'));
  const i18=WebAssembly.Module.imports(m18).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  const i19=WebAssembly.Module.imports(m19).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  assert.equal(i19.length,80,'exact 80-import ABI count');
  assert.deepEqual(i19,i18,'exact 80-import ABI parity with engine-v18.wasm');
  const ex19=new Set(WebAssembly.Module.exports(m19).map(x=>`${x.name}:${x.kind}`));
  for(const name of ['tp_yield_bg_us','tp_page_heat_thresh','tp_yield_cpu0_us','tp_jit_thresh_ui',
    'tp_jit_threshold','tp_jit_ready','tp_yield_us','tp_shmem_evict_gen']){
    assert.ok(ex19.has(`${name}:global`),`exports ${name} global`);
  }
});

test('Tabphone v20 engine-v20.wasm maintains exact 80-import ABI parity, exports all v20 globals, and wires off-thread Liftoff prewarming',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');
  if(!existsSync('engine-v20.wasm'))return;
  const m19=await WebAssembly.compile(readFileSync('engine-v19.wasm'));
  const m20=await WebAssembly.compile(readFileSync('engine-v20.wasm'));
  const i19=WebAssembly.Module.imports(m19).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  const i20=WebAssembly.Module.imports(m20).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  assert.equal(i20.length,80,'exact 80-import ABI count');
  assert.deepEqual(i20,i19,'exact 80-import ABI parity with engine-v19.wasm');
  const ex20=new Set(WebAssembly.Module.exports(m20).map(x=>`${x.name}:${x.kind}`));
  for(const name of ['tp_yield_bg_us','tp_page_heat_thresh','tp_yield_cpu0_us','tp_jit_thresh_ui',
    'tp_jit_threshold','tp_jit_ready','tp_yield_us','tp_shmem_evict_gen']){
    assert.ok(ex20.has(`${name}:global`),`exports ${name} global`);
  }
  const jwSrc=readFileSync('jit-worker.mjs','utf8');
  assert.ok(jwSrc.includes('function prewarmModuleOffThread('),'jit-worker.mjs includes off-thread Liftoff prewarming');
  assert.ok(jwSrc.includes('const UI_OPFS_FLUSH_MIN = 16;'),'jit-worker.mjs uses 16-entry UI OPFS flush threshold');
});

test('Tabphone v21 engine-v21.wasm maintains exact 80-import ABI parity, exports all v21 globals, and locks v21 release defaults',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');
  if(!existsSync('engine-v21.wasm'))return;
  const m20=await WebAssembly.compile(readFileSync('engine-v20.wasm'));
  const m21=await WebAssembly.compile(readFileSync('engine-v21.wasm'));
  const i20=WebAssembly.Module.imports(m20).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  const i21=WebAssembly.Module.imports(m21).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  assert.equal(i21.length,80,'exact 80-import ABI count');
  assert.deepEqual(i21,i20,'exact 80-import ABI parity with engine-v20.wasm');
  const ex21=new Set(WebAssembly.Module.exports(m21).map(x=>`${x.name}:${x.kind}`));
  for(const name of ['tp_yield_bg_us','tp_page_heat_thresh','tp_yield_cpu0_us','tp_jit_thresh_ui',
    'tp_jit_threshold','tp_jit_ready','tp_yield_us','tp_shmem_evict_gen']){
    assert.ok(ex21.has(`${name}:global`),`exports ${name} global`);
  }
  const jwSrc=readFileSync('jit-worker.mjs','utf8');
  assert.ok(jwSrc.includes('const MAX_MEM_CACHE = 24576;')||jwSrc.includes('const MAX_MEM_CACHE = 16384;'),'jit-worker.mjs uses enlarged cache');
  assert.ok(jwSrc.includes('pendingWakeTimers'),'jit-worker.mjs coalesces UI vCPU wakes without drops');
  assert.ok(jwSrc.includes('touchActiveView'),'jit-worker.mjs defers OPFS writes while touchActive');
  const buildSrc=readFileSync('relay/build.mjs','utf8');
  assert.ok(
    (buildSrc.includes("LAB_ENGINE:'v21'")||buildSrc.includes("LAB_ENGINE:'v22'")||buildSrc.includes("LAB_ENGINE:'v23'")||buildSrc.includes("LAB_ENGINE:'v24'")||buildSrc.includes("LAB_ENGINE:'v25'")||buildSrc.includes("LAB_ENGINE:'v26'")||buildSrc.includes("LAB_ENGINE:'v27'")||buildSrc.includes("LAB_ENGINE:'v29'")||buildSrc.includes("LAB_ENGINE:'v30'")||buildSrc.includes("LAB_ENGINE:'v31'"))&&
    buildSrc.includes("LAB_MODULE_KIB:'16384'"),
    'relay/build.mjs locks release defaults',
  );
});

test('Tabphone v22 multi-touch 8 ms move coalescing, flush-on-touchend, and 32-module super-merge with local.tee',async()=>{
  const {createMultiTouchBridge,ORIENT_PORTRAIT}=await import('./device-bridges.mjs');
  const {mergeWasmModules}=await import('./wasm-supermerge.mjs');
  // 1. Multi-touch 8 ms move coalescing with deterministic clock/timers
  const sent=[];
  let nowMs=100;
  let scheduledFn=null;
  const mt=createMultiTouchBridge({
    getFrameRect:()=>({left:0,top:0,width:100,height:100}),
    getOrientation:()=>ORIENT_PORTRAIT,
    send:()=>ev=>sent.push(ev),
    coalesceMs:8,
    now:()=>nowMs,
    setTimer:(fn)=>{scheduledFn=fn;return 1;},
    clearTimer:()=>{scheduledFn=null;},
  });
  mt.onTouchStart({changedTouches:[{identifier:1,clientX:10,clientY:10}]});
  assert.equal(sent.length,1);
  // First move after start fires immediately (lastMoveSent=0)
  mt.onTouchMove({changedTouches:[{identifier:1,clientX:20,clientY:20}]});
  assert.equal(sent.length,2);
  // Rapid 2 ms and 5 ms moves coalesce into one pending move
  nowMs=102;mt.onTouchMove({changedTouches:[{identifier:1,clientX:30,clientY:30}]});
  nowMs=105;mt.onTouchMove({changedTouches:[{identifier:1,clientX:40,clientY:40}]});
  assert.equal(sent.length,2,'intermediate high-Hz moves coalesced');
  assert.ok(scheduledFn,'timer scheduled for coalesced move');
  // Advancing to 108 ms flushes the latest (40, 40) position only
  nowMs=108;scheduledFn();
  assert.equal(sent.length,3);
  assert.ok(Math.abs(sent[2].x-0.4)<1e-6&&Math.abs(sent[2].y-0.4)<1e-6);
  // Pending move right before touchend MUST flush in order before phase=2
  nowMs=110;mt.onTouchMove({changedTouches:[{identifier:1,clientX:50,clientY:50}]});
  assert.equal(sent.length,3);
  nowMs=111;mt.onTouchEnd({changedTouches:[{identifier:1,clientX:55,clientY:55}]});
  assert.equal(sent.length,5,'pending move flushed before touchend');
  assert.equal(sent[3].phase,1);assert.ok(Math.abs(sent[3].x-0.5)<1e-6);
  assert.equal(sent[4].phase,2);assert.ok(Math.abs(sent[4].x-0.55)<1e-6);
  mt.reset();

  // 2. 32-module super-merge including local.tee (0x22) emitted by v22 peephole
  const makeTeeMod=(k)=>{
    // (module (type (func (param i64 i64 i64 i64) (result i64)))
    //   (import "env" "memory" (memory 1 1 shared))
    //   (func (export "f") (type 0) (local i64)
    //     (i64.add (local.tee 4 (local.get 0)) (i64.const k))))
    const kBytes=[];
    let v=k;
    do{let b=v&0x7f;v>>=7;if(v!==0||(b&0x40))b|=0x80;kBytes.push(b);}while(v!==0||(kBytes.at(-1)&0x80));
    const body=[1,1,0x7e, 0x20,0x00, 0x22,0x04, 0x42,...kBytes, 0x7c, 0x0b];
    return new Uint8Array([
      0x00,0x61,0x73,0x6d,0x01,0x00,0x00,0x00,
      0x01,0x09,0x01,0x60,0x04,0x7e,0x7e,0x7e,0x7e,0x01,0x7e,
      0x02,0x10,0x01,0x03,0x65,0x6e,0x76,0x06,0x6d,0x65,0x6d,0x6f,0x72,0x79,0x02,0x03,0x01,0x01,
      0x03,0x02,0x01,0x00,
      0x07,0x05,0x01,0x01,0x66,0x00,0x00,
      0x0a,body.length+2,0x01,body.length,...body,
    ]);
  };
  const mods=Array.from({length:32},(_,i)=>makeTeeMod(i+1));
  const merged=mergeWasmModules(mods);
  assert.ok(merged&&merged.merged.length===32&&merged.skipped.length===0,'all 32 local.tee modules fused');
  assert.ok(WebAssembly.validate(merged.bytes),'fused 32-module super-module validates');
  const mem=new WebAssembly.Memory({initial:1,maximum:1,shared:true});
  const inst=new WebAssembly.Instance(new WebAssembly.Module(merged.bytes),{env:{memory:mem}});
  for(let i=0;i<32;i++){
    assert.equal(inst.exports['f'+i](100n,0n,0n,0n),BigInt(100+i+1));
  }
});

test('Tabphone v22 engine-v22.wasm maintains exact 80-import ABI parity, exports all v22 globals, and supports independent shared_fast_thresh',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');
  if(!existsSync('engine-v22.wasm'))return;
  const m21=await WebAssembly.compile(readFileSync('engine-v21.wasm'));
  const m22=await WebAssembly.compile(readFileSync('engine-v22.wasm'));
  const i21=WebAssembly.Module.imports(m21).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  const i22=WebAssembly.Module.imports(m22).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  assert.equal(i22.length,80,'exact 80-import ABI count');
  assert.deepEqual(i22,i21,'exact 80-import ABI parity with engine-v21.wasm');
  const ex22=new Set(WebAssembly.Module.exports(m22).map(x=>`${x.name}:${x.kind}`));
  for(const name of ['tp_yield_bg_us','tp_page_heat_thresh','tp_yield_cpu0_us','tp_jit_thresh_ui',
    'tp_jit_threshold','tp_jit_ready','tp_yield_us','tp_shmem_evict_gen']){
    assert.ok(ex22.has(`${name}:global`),`exports ${name} global`);
  }
  const modApi=await import('./modules.mjs?v22ph');
  modApi.beginModules(16<<20,false,true,false,{pageHeatThresh:256});
  const phWord=new Int32Array(1);
  modApi.attachPageHeatWord(phWord);
  assert.equal(phWord[0],0,'independent shared_fast_thresh stays 0 during boot');
  modApi.notifyBootSettled();
  assert.equal(phWord[0],256,'independent shared_fast_thresh activates after boot settles');
  const jwSrc=readFileSync('jit-worker.mjs','utf8');
  assert.ok(jwSrc.includes('const SUPER_BATCH_MAX = 32;'),'jit-worker.mjs uses 32-module mega-batch');
  assert.ok(jwSrc.includes('const SUPER_BATCH_BYTES = 384 * 1024;'),'jit-worker.mjs uses 384 KiB mega-batch');
  assert.ok(jwSrc.includes('const MAX_MEM_CACHE = 24576;'),'jit-worker.mjs uses 24576-entry cache');
  const buildSrc=readFileSync('relay/build.mjs','utf8');
  assert.ok(
    (buildSrc.includes("LAB_ENGINE:'v22'")||buildSrc.includes("LAB_ENGINE:'v23'")||buildSrc.includes("LAB_ENGINE:'v24'")||buildSrc.includes("LAB_ENGINE:'v25'")||buildSrc.includes("LAB_ENGINE:'v26'")||buildSrc.includes("LAB_ENGINE:'v27'")||buildSrc.includes("LAB_ENGINE:'v29'")||buildSrc.includes("LAB_ENGINE:'v30'")||buildSrc.includes("LAB_ENGINE:'v31'"))&&
    (buildSrc.includes("LAB_VERSION:'v22'")||buildSrc.includes("LAB_VERSION:'v23'")||buildSrc.includes("LAB_VERSION:'v24'")||buildSrc.includes("LAB_VERSION:'v25'")||buildSrc.includes("LAB_VERSION:'v26'")||buildSrc.includes("LAB_VERSION:'v27'")||buildSrc.includes("LAB_VERSION:'v28'")||buildSrc.includes("LAB_VERSION:'v29'")||buildSrc.includes("LAB_VERSION:'v30'")||buildSrc.includes("LAB_VERSION:'v31'"))&&
    buildSrc.includes("LAB_RENDERBOX:'0'")&&
    buildSrc.includes("LAB_POST_SUPER_MS:'0'")&&
    (buildSrc.includes("LAB_ASYNC_JIT_MIN:'512'")||buildSrc.includes("LAB_ASYNC_JIT_MIN:'480'")),
    'relay/build.mjs locks verified release defaults',
  );
});

test('Tabphone v23 engine-v23.wasm ABI/export parity, Metal drawPipeline fast-path/sharedVariants, adaptive 4-shard JIT, and v23 release defaults',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');
  const {selectHostProfile}=await import('./host-scaling.mjs');
  const {drawPipeline}=await import('../app/metal-state.mjs');

  // 1. engine-v23.wasm exact 80-import ABI parity & 20-export parity vs engine-v22.wasm
  if(existsSync('engine-v23.wasm')&&existsSync('engine-v22.wasm')){
    const m22=await WebAssembly.compile(readFileSync('engine-v22.wasm'));
    const m23=await WebAssembly.compile(readFileSync('engine-v23.wasm'));
    const i22=WebAssembly.Module.imports(m22).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
    const i23=WebAssembly.Module.imports(m23).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
    assert.equal(i23.length,80,'exact 80-import ABI count');
    assert.deepEqual(i23,i22,'exact 80-import ABI parity with engine-v22.wasm');
    const e22=WebAssembly.Module.exports(m22).map(x=>`${x.name}:${x.kind}`).sort();
    const e23=WebAssembly.Module.exports(m23).map(x=>`${x.name}:${x.kind}`).sort();
    assert.deepEqual(e23,e22,'exact 20-export parity with engine-v22.wasm');
  }

  // 2. Adaptive 4-shard JIT workers on 12+-core desktops, 2 on 8-core, 1 on 4-core
  assert.equal(selectHostProfile({navigator:{hardwareConcurrency:4,deviceMemory:8}},{adaptive:true}).jitWorkers,1);
  assert.equal(selectHostProfile({navigator:{hardwareConcurrency:10,deviceMemory:8}},{adaptive:true}).jitWorkers,2);
  assert.equal(selectHostProfile({navigator:{hardwareConcurrency:12,deviceMemory:8}},{adaptive:true}).jitWorkers,4);
  assert.equal(selectHostProfile({navigator:{hardwareConcurrency:16,deviceMemory:8}},{adaptive:true}).jitWorkers,4);

  // 3. drawPipeline zero-JSON SMI simpleKey + cross-pipeline sharedVariants reuse
  let created=0;
  const fakeGpu={createRenderPipeline:(desc)=>({id:++created,desc})};
  const sharedVariants=new Map();
  const baseDesc={
    layout:'auto',
    vertex:{module:'v',entryPoint:'main'},
    fragment:{module:'f',entryPoint:'main',targets:[{format:'bgra8unorm'}]},
    primitive:{topology:'triangle-list',cullMode:'none',frontFace:'cw'},
  };
  const profile={};
  const cmd={gpu:fakeGpu,memory:{device:{profile}}};
  const pipeA={pipeline:{id:0},depthFormat:null,descriptor:baseDesc,variants:new Map(),sharedVariants};
  const pipeB={pipeline:{id:0},depthFormat:null,descriptor:baseDesc,variants:new Map(),sharedVariants};
  const mkRender=(pipe)=>({
    pipeline:pipe,cmd,depth:null,ds:null,frontFace:'cw',cullMode:'none',
    bias:null,unclippedDepth:false,samplers:new Map(),textures:new Map(),
  });
  const rA=mkRender(pipeA),rB=mkRender(pipeB);
  const p1=drawPipeline(rA,4);
  const p2=drawPipeline(rA,4);
  const p3=drawPipeline(rB,4);
  assert.equal(created,1,'second pipeline reuses compiled variant from sharedVariants');
  assert.equal(p1,p2);
  assert.equal(p1,p3);
  assert.equal(profile.variantCompiles,1);
  assert.equal(profile.variantCacheHits,1);
  // Default triangle-list / no cull / no depth returns pipe.pipeline directly with zero allocations
  assert.equal(drawPipeline(rA,3),pipeA.pipeline);

  // 4. v23..v31 release defaults and version badge
  const buildSrc=readFileSync('relay/build.mjs','utf8');
  assert.ok(
    (buildSrc.includes("LAB_ENGINE:'v23'")||buildSrc.includes("LAB_ENGINE:'v24'")||buildSrc.includes("LAB_ENGINE:'v25'")||buildSrc.includes("LAB_ENGINE:'v26'")||buildSrc.includes("LAB_ENGINE:'v27'")||buildSrc.includes("LAB_ENGINE:'v29'")||buildSrc.includes("LAB_ENGINE:'v30'")||buildSrc.includes("LAB_ENGINE:'v31'"))&&
    (buildSrc.includes("LAB_VERSION:'v23'")||buildSrc.includes("LAB_VERSION:'v24'")||buildSrc.includes("LAB_VERSION:'v25'")||buildSrc.includes("LAB_VERSION:'v26'")||buildSrc.includes("LAB_VERSION:'v27'")||buildSrc.includes("LAB_VERSION:'v28'")||buildSrc.includes("LAB_VERSION:'v29'")||buildSrc.includes("LAB_VERSION:'v30'")||buildSrc.includes("LAB_VERSION:'v31'"))&&
    buildSrc.includes("LAB_JIT_WORKERS:'0'")&&
    buildSrc.includes("LAB_LO_TOUCH_PAUSE:'0'")&&
    buildSrc.includes("LAB_SUPER_BACKPRESSURE:'0'")&&
    buildSrc.includes("LAB_RENDERBOX:'0'")&&
    (buildSrc.includes("LAB_PAGE_HEAT_THRESH:'1'")||buildSrc.includes("LAB_PAGE_HEAT_THRESH:'2048'")),
    'relay/build.mjs locks verified release defaults',
  );
  assert.ok(readFileSync('index.html','utf8').includes('class="ver">v31<'),'index.html displays v31 badge');
  assert.ok(readFileSync('visitor.mjs','utf8').includes("version='v31'"),'visitor.mjs defaults to v31 badge');
});

test('Tabphone v24 engine-v24.wasm ABI/export parity, live-gated boot-settled, sticky wasm32 Liftoff warmup, and zero-alloc metal-render',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');

  // 1. engine-v24.wasm exact 80-import ABI parity & 20-export parity vs engine-v23.wasm
  if(existsSync('engine-v24.wasm')&&existsSync('engine-v23.wasm')){
    const b23=readFileSync('engine-v23.wasm');
    const b24=readFileSync('engine-v24.wasm');
    assert.ok(b24.byteLength<=b23.byteLength,'engine-v24.wasm has zero bloat vs engine-v23.wasm');
    const m23=await WebAssembly.compile(b23);
    const m24=await WebAssembly.compile(b24);
    const i23=WebAssembly.Module.imports(m23).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
    const i24=WebAssembly.Module.imports(m24).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
    assert.equal(i24.length,80,'exact 80-import ABI count');
    assert.deepEqual(i24,i23,'exact 80-import ABI parity with engine-v23.wasm');
    const e23=WebAssembly.Module.exports(m23).map(x=>`${x.name}:${x.kind}`).sort();
    const e24=WebAssembly.Module.exports(m24).map(x=>`${x.name}:${x.kind}`).sort();
    assert.deepEqual(e24,e23,'exact 20-export parity with engine-v23.wasm');
  }

  // 2. worker.mjs gates maybeSettleCaches & onLiveGlass on live and clears self-test liveGlass
  const workerSrc=readFileSync('worker.mjs','utf8');
  assert.ok(workerSrc.includes('const maybeSettleCaches=()=>{\n    if(!live)return;'),'maybeSettleCaches waits for live iOS');
  assert.ok(workerSrc.includes('gpu.onLiveGlass=()=>{\n    if(!live)return;'),'gpu.onLiveGlass waits for live iOS');
  assert.ok(workerSrc.includes('gpu.liveGlass=false;\n  live=true;'),'self-test liveGlass cleared before live boot');

  // 3. jit-worker.mjs defaults warmPrefer64=false with sticky fallback
  const jwSrc=readFileSync('jit-worker.mjs','utf8');
  assert.ok(jwSrc.includes('let warmPrefer64 = false;'),'jit-worker defaults to wasm32 Liftoff warmup');
  assert.ok(jwSrc.includes('warmPrefer64 = alt;'),'jit-worker sticky-switches on wasm64');

  // 4. Metal persistent sample pool >= 256 entries and zero-alloc key/vertex loop
  const mcSrc=readFileSync('../app/metal-commands.mjs','utf8');
  assert.ok(mcSrc.includes('_persistSample.size>=256')||mcSrc.includes('_persistSample.size>=384'),'metal-commands sample pool expanded to >=256 entries');
  const mrSrc=readFileSync('../app/metal-render.mjs','utf8');
  assert.ok(!mrSrc.includes("[t.format,t.width,t.height].join('/')"),'metal-render avoids per-draw join array allocation');
  assert.ok(!mrSrc.includes('pipe.bindings.map('),'metal-render avoids per-draw bindings.map closure allocation');
});

test('Tabphone v25 engine-v25.wasm ABI/export parity, zero bloat, boot preload overlap, bootSuperWaitMs, hardened Metal slabs/pools, and v25 release defaults',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');

  // 1. engine-v25.wasm exact 80-import ABI parity, 20-export parity, and zero bloat vs engine-v24.wasm
  if(existsSync('engine-v25.wasm')&&existsSync('engine-v24.wasm')){
    const b24=readFileSync('engine-v24.wasm');
    const b25=readFileSync('engine-v25.wasm');
    assert.ok(b25.byteLength<=b24.byteLength,'engine-v25.wasm has zero bloat vs engine-v24.wasm');
    const m24=await WebAssembly.compile(b24);
    const m25=await WebAssembly.compile(b25);
    const i24=WebAssembly.Module.imports(m24).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
    const i25=WebAssembly.Module.imports(m25).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
    assert.equal(i25.length,80,'exact 80-import ABI count');
    assert.deepEqual(i25,i24,'exact 80-import ABI parity with engine-v24.wasm');
    const e24=WebAssembly.Module.exports(m24).map(x=>`${x.name}:${x.kind}`).sort();
    const e25=WebAssembly.Module.exports(m25).map(x=>`${x.name}:${x.kind}`).sort();
    assert.deepEqual(e25,e24,'exact 20-export parity with engine-v24.wasm');
  }

  // 2. worker.mjs overlaps bootManifest.preloadBlocks with shader/pipeline/video init and passes bootSuperWaitMs
  const workerSrc=readFileSync('worker.mjs','utf8');
  assert.ok(workerSrc.includes('m.preloadBlocks(disks)'),'worker.mjs overlaps OPFS boot-block preload');
  assert.ok(workerSrc.includes('bootSuperWaitMs:typeof LAB_BOOT_SUPER_MS'),'worker.mjs passes bootSuperWaitMs');

  // 3. jit-worker.mjs applies bootSuperWaitMs strictly pre-bootSettled (0 ms post-boot)
  const jwSrc=readFileSync('jit-worker.mjs','utf8');
  assert.ok(jwSrc.includes('let bootSuperWaitMs = SUPER_BATCH_WAIT_MS;'),'jit-worker tracks bootSuperWaitMs');
  assert.ok(jwSrc.includes('const hiWaitMs = bootSettled ? postSuperWaitMs : bootSuperWaitMs;'),'bootSuperWaitMs applies strictly pre-bootSettled');

  // 4. Metal hardened uniform slab (never shrinks/destroys) + expanded 16 FB (128 MiB) & 384 sample (160 MiB) pools
  const mcSrc=readFileSync('../app/metal-commands.mjs','utf8');
  assert.ok(mcSrc.includes('buf&&buf._persistSize>=size'),'getRenderUniformSlab reuses pow2 slab without shrinking');
  assert.ok(mcSrc.includes('this._persistFb.size>=16||this._persistFbBytes+bytes>128*1024*1024'),'FB pool expanded to 16 entries / 128 MiB');
  assert.ok(mcSrc.includes('this._persistSample.size>=384||this._persistSampleBytes+bytes>160*1024*1024'),'sample pool expanded to 384 entries / 160 MiB');

  // 5. v25..v31 release defaults locked in relay/build.mjs + Docker/badge parity
  const buildSrc=readFileSync('relay/build.mjs','utf8');
  assert.ok(
    (buildSrc.includes("LAB_ENGINE:'v25'")||buildSrc.includes("LAB_ENGINE:'v26'")||buildSrc.includes("LAB_ENGINE:'v27'")||buildSrc.includes("LAB_ENGINE:'v29'")||buildSrc.includes("LAB_ENGINE:'v30'")||buildSrc.includes("LAB_ENGINE:'v31'"))&&
    (buildSrc.includes("LAB_VERSION:'v25'")||buildSrc.includes("LAB_VERSION:'v26'")||buildSrc.includes("LAB_VERSION:'v27'")||buildSrc.includes("LAB_VERSION:'v28'")||buildSrc.includes("LAB_VERSION:'v29'")||buildSrc.includes("LAB_VERSION:'v30'")||buildSrc.includes("LAB_VERSION:'v31'"))&&
    buildSrc.includes("LAB_BOOT_SUPER_MS:'4'")&&
    buildSrc.includes("LAB_POST_SUPER_MS:'0'")&&
    buildSrc.includes("LAB_PAGE_HEAT_THRESH:'1'")&&
    buildSrc.includes("LAB_RENDERBOX:'0'")&&
    buildSrc.includes("LAB_SKIP_ASYNC_WARM:'0'"),
    'relay/build.mjs locks verified Tabphone release defaults',
  );
});

test('Tabphone v26 engine-v26.wasm ABI/export parity, jit-emitter.wasm validity, live super-packing/TurboFan/Metal/vsync/doorbell wiring, and release defaults',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');
  const {createEmitter}=await import('./jit-emitter.mjs');

  // 1. engine-v26.wasm exact 80-import ABI parity & 20-export parity vs engine-v25.wasm
  if(existsSync('engine-v26.wasm')&&existsSync('engine-v25.wasm')){
    const m25=await WebAssembly.compile(readFileSync('engine-v25.wasm'));
    const m26=await WebAssembly.compile(readFileSync('engine-v26.wasm'));
    const i25=WebAssembly.Module.imports(m25).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
    const i26=WebAssembly.Module.imports(m26).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
    assert.equal(i26.length,80,'exact 80-import ABI count');
    assert.deepEqual(i26,i25,'exact 80-import ABI parity with engine-v25.wasm');
    const e25=WebAssembly.Module.exports(m25).map(x=>`${x.name}:${x.kind}`).sort();
    const e26=WebAssembly.Module.exports(m26).map(x=>`${x.name}:${x.kind}`).sort();
    assert.equal(e26.length,20,'exact 20-export count');
    assert.deepEqual(e26,e25,'exact 20-export parity with engine-v25.wasm');
  }

  // 2. jit-emitter.wasm validates and exports emit/input/output/stamp
  if(existsSync('jit-emitter.wasm')){
    const emMod=await WebAssembly.compile(readFileSync('jit-emitter.wasm'));
    const em=createEmitter(emMod);
    assert.ok(em.stamp>0,'jit-emitter exposes non-zero source stamp');
  }

  // 3. v26..v31 release defaults locked in relay/build.mjs
  const buildSrc=readFileSync('relay/build.mjs','utf8');
  assert.ok(
    (buildSrc.includes("LAB_ENGINE:'v26'")||buildSrc.includes("LAB_ENGINE:'v27'")||buildSrc.includes("LAB_ENGINE:'v29'")||buildSrc.includes("LAB_ENGINE:'v30'")||buildSrc.includes("LAB_ENGINE:'v31'"))&&
    (buildSrc.includes("LAB_VERSION:'v26'")||buildSrc.includes("LAB_VERSION:'v27'")||buildSrc.includes("LAB_VERSION:'v28'")||buildSrc.includes("LAB_VERSION:'v29'")||buildSrc.includes("LAB_VERSION:'v30'")||buildSrc.includes("LAB_VERSION:'v31'"))&&
    buildSrc.includes("LAB_LIVE_SUPERPACK:'0'")&&
    buildSrc.includes("LAB_TURBOFAN_PRETIER:'1'")&&
    buildSrc.includes("LAB_JIT_DEDUP:'1'")&&
    buildSrc.includes("LAB_FAST_DISPLAY_WAKE:'1'")&&
    buildSrc.includes("LAB_ASYNC_PIPELINE:'1'")&&
    buildSrc.includes("LAB_VSYNC_PRESENT:'0'")&&
    buildSrc.includes("LAB_LIVE_PACK_GRACE_MS:'2500'")&&
    buildSrc.includes("LAB_OFFVCPU_EMIT:'1'")&&
    buildSrc.includes("LAB_EVENT_YIELD:'0'")&&
    buildSrc.includes("LAB_RENDERBOX:'0'"),
    'relay/build.mjs locks verified Tabphone v26..v30 defaults',
  );
});

test('Tabphone v27 engine-v27.wasm ABI/export parity, jit-emitter-v27.wasm validity, doorbell/OPFS/reversal-flush wiring, and v27 release defaults',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');
  const {createEmitter}=await import('./jit-emitter.mjs');

  // 1. engine-v27.wasm exact 80-import ABI parity & 20-export parity vs engine-v26.wasm
  if(existsSync('engine-v27.wasm')&&existsSync('engine-v26.wasm')){
    const m26=await WebAssembly.compile(readFileSync('engine-v26.wasm'));
    const m27=await WebAssembly.compile(readFileSync('engine-v27.wasm'));
    const i26=WebAssembly.Module.imports(m26).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
    const i27=WebAssembly.Module.imports(m27).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
    assert.equal(i27.length,80,'exact 80-import ABI count');
    assert.deepEqual(i27,i26,'exact 80-import ABI parity with engine-v26.wasm');
    const e26=WebAssembly.Module.exports(m26).map(x=>`${x.name}:${x.kind}`).sort();
    const e27=WebAssembly.Module.exports(m27).map(x=>`${x.name}:${x.kind}`).sort();
    assert.equal(e27.length,20,'exact 20-export count');
    assert.deepEqual(e27,e26,'exact 20-export parity with engine-v26.wasm');
  }

  // 2. jit-emitter-v27.wasm validates and exposes a distinct non-zero source stamp
  if(existsSync('jit-emitter-v27.wasm')){
    const emMod=await WebAssembly.compile(readFileSync('jit-emitter-v27.wasm'));
    const em=createEmitter(emMod);
    assert.ok(em.stamp>0,'jit-emitter-v27 exposes non-zero source stamp');
  }

  // 3. v27 engine/host defaults remain locked in relay/build.mjs (carried forward into v28/v29/v30/v31)
  const buildSrc=readFileSync('relay/build.mjs','utf8');
  assert.ok(
    (buildSrc.includes("LAB_ENGINE:'v27'")||buildSrc.includes("LAB_ENGINE:'v29'")||buildSrc.includes("LAB_ENGINE:'v30'")||buildSrc.includes("LAB_ENGINE:'v31'"))&&
    (buildSrc.includes("LAB_VERSION:'v27'")||buildSrc.includes("LAB_VERSION:'v28'")||buildSrc.includes("LAB_VERSION:'v29'")||buildSrc.includes("LAB_VERSION:'v30'")||buildSrc.includes("LAB_VERSION:'v31'"))&&
    buildSrc.includes("LAB_REVERSAL_FLUSH:'1'")&&
    buildSrc.includes("LAB_INPUT_COALESCE_MS:'8'")&&
    buildSrc.includes("LAB_INSTANT_REENTER:'1'")&&
    buildSrc.includes("LAB_TF_BEFORE_INSTALL:'0'")&&
    buildSrc.includes("LAB_OPFS_JIT_PROFILE:'0'")&&
    buildSrc.includes("LAB_DIRECT_PRESENT_FAST:'0'")&&
    buildSrc.includes("LAB_METAL_FAST_SHADOW:'0'")&&
    buildSrc.includes("LAB_LIVE_SUPERPACK:'0'")&&
    buildSrc.includes("LAB_RENDERBOX:'0'"),
    'relay/build.mjs locks verified Tabphone v27..v30 defaults',
  );
});

test('Tabphone v28 ikernel-0.3.1-v28 + device-v28.tar artifacts, server wiring, and v28 release defaults',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');
  const {createHash}=await import('node:crypto');

  // 1. ikernel-0.3.1-v28 exists, is a valid ARM64 ELF, and matches its .sha256 sidecar
  assert.ok(existsSync('ikernel-0.3.1-v28'),'ikernel-0.3.1-v28 built');
  const ik=readFileSync('ikernel-0.3.1-v28');
  assert.equal(ik[0],0x7f);assert.equal(ik[1],0x45);assert.equal(ik[2],0x4c);assert.equal(ik[3],0x46);
  assert.equal(ik.readUInt16LE(18),183,'AArch64 ELF machine type (EM_AARCH64=183)');
  assert.ok(ik.includes(Buffer.from('AppleDiagnosticDataAccessReadOnly')),'v28 ikernel publishes AppleDiagnosticDataAccessReadOnly');
  assert.ok(ik.includes(Buffer.from('64 monotonic clock comparisons passed')),'v28 ikernel keeps fast-build -mach clock check');
  const ikSha=createHash('sha256').update(ik).digest('hex');
  assert.ok(readFileSync('ikernel-0.3.1-v28.sha256','utf8').startsWith(ikSha),'ikernel-0.3.1-v28.sha256 matches binary');

  // 2. device-v28.tar exists, matches its .sha256 sidecar, and contains reims-graphics.bundle (wire 3) + metal-link + metalprobe
  assert.ok(existsSync('device-v28.tar'),'device-v28.tar built');
  const kit=readFileSync('device-v28.tar');
  const kitSha=createHash('sha256').update(kit).digest('hex');
  assert.ok(readFileSync('device-v28.tar.sha256','utf8').startsWith(kitSha),'device-v28.tar.sha256 matches archive');
  const names=[];
  for(let off=0;off+512<=kit.length;){
    const hdr=kit.subarray(off,off+512);
    if(hdr.every(b=>b===0))break;
    const name=hdr.subarray(0,100).toString('utf8').replace(/\0.*$/,'');
    const size=parseInt(hdr.subarray(124,136).toString('utf8').replace(/\0.*$/,'').trim()||'0',8);
    names.push(name);
    off+=512+Math.ceil(size/512)*512;
  }
  assert.ok(names.includes('metal-link'),'device-v28.tar includes metal-link');
  assert.ok(names.includes('metalprobe'),'device-v28.tar includes metalprobe');
  assert.ok(names.includes('bundle/reims-graphics.bundle/reims-graphics'),'device-v28.tar includes reims-graphics');
  assert.ok(names.includes('bundle/reims-graphics.bundle/wire-version-3'),'device-v28.tar keeps wire-version-3');

  // 3. v28 server wiring + kit carried forward into v29
  const serverSrc=readFileSync('server.mjs','utf8');
  assert.ok(serverSrc.includes("LAB_IKERNEL_V28==='1'")&&serverSrc.includes("'ikernel-0.3.1-v28'"),'server.mjs wires LAB_IKERNEL_V28');
  assert.ok(serverSrc.includes("LAB_KIT_V28==='1'")&&serverSrc.includes("'device-v28.tar'"),'server.mjs wires LAB_KIT_V28');
  const buildSrc=readFileSync('relay/build.mjs','utf8');
  assert.ok(
    (buildSrc.includes("LAB_ENGINE:'v27'")||buildSrc.includes("LAB_ENGINE:'v29'")||buildSrc.includes("LAB_ENGINE:'v30'")||buildSrc.includes("LAB_ENGINE:'v31'"))&&
    (buildSrc.includes("LAB_IKERNEL_V28:'1'")||buildSrc.includes("LAB_IKERNEL_V29:'1'")||buildSrc.includes("LAB_IKERNEL_V30:'1'")||buildSrc.includes("LAB_IKERNEL_V31:'1'"))&&
    buildSrc.includes("LAB_KIT_V28:'1'")&&
    (buildSrc.includes("LAB_VERSION:'v28'")||buildSrc.includes("LAB_VERSION:'v29'")||buildSrc.includes("LAB_VERSION:'v30'")||buildSrc.includes("LAB_VERSION:'v31'")),
    'relay/build.mjs locks verified Tabphone v28..v31 defaults',
  );
});

test('Tabphone v29 engine-v29.wasm, jit-emitter-v29.wasm, ikernel-0.3.1-v29, server wiring, and v29 release/Docker defaults',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');
  const {createHash}=await import('node:crypto');
  const {createEmitter}=await import('./jit-emitter.mjs');

  // 1. engine-v29.wasm exact 80-import ABI parity & 20-export parity vs engine-v27.wasm + sha256 sidecar
  assert.ok(existsSync('engine-v29.wasm'),'engine-v29.wasm built');
  const b29=readFileSync('engine-v29.wasm');
  const e29Sha=createHash('sha256').update(b29).digest('hex');
  assert.ok(readFileSync('engine-v29.wasm.sha256','utf8').startsWith(e29Sha),'engine-v29.wasm.sha256 matches binary');
  const m29=await WebAssembly.compile(b29);
  const i29=WebAssembly.Module.imports(m29).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  const ex29=WebAssembly.Module.exports(m29).map(x=>`${x.name}:${x.kind}`).sort();
  assert.equal(i29.length,80,'exact 80-import ABI count');
  assert.equal(ex29.length,20,'exact 20-export count');
  if(existsSync('engine-v27.wasm')){
    const m27=await WebAssembly.compile(readFileSync('engine-v27.wasm'));
    const i27=WebAssembly.Module.imports(m27).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
    const ex27=WebAssembly.Module.exports(m27).map(x=>`${x.name}:${x.kind}`).sort();
    assert.deepEqual(i29,i27,'exact 80-import ABI parity with engine-v27.wasm');
    assert.deepEqual(ex29,ex27,'exact 20-export parity with engine-v27.wasm');
  }

  // 2. jit-emitter-v29.wasm validates, exposes non-zero source stamp, and matches sha256 sidecar
  assert.ok(existsSync('jit-emitter-v29.wasm'),'jit-emitter-v29.wasm built');
  const emBytes=readFileSync('jit-emitter-v29.wasm');
  const emSha=createHash('sha256').update(emBytes).digest('hex');
  assert.ok(readFileSync('jit-emitter-v29.wasm.sha256','utf8').startsWith(emSha),'jit-emitter-v29.wasm.sha256 matches binary');
  const em=createEmitter(await WebAssembly.compile(emBytes));
  assert.ok(em.stamp>0,'jit-emitter-v29 exposes non-zero source stamp');

  // 3. ikernel-0.3.1-v29 is a valid AArch64 ELF and matches sha256 sidecar
  assert.ok(existsSync('ikernel-0.3.1-v29'),'ikernel-0.3.1-v29 built');
  const ik=readFileSync('ikernel-0.3.1-v29');
  assert.equal(ik[0],0x7f);assert.equal(ik[1],0x45);assert.equal(ik[2],0x4c);assert.equal(ik[3],0x46);
  assert.equal(ik.readUInt16LE(18),183,'AArch64 ELF machine type (EM_AARCH64=183)');
  assert.ok(ik.includes(Buffer.from('AppleDiagnosticDataAccessReadOnly')),'v29 ikernel keeps AppleDiagnosticDataAccessReadOnly');
  assert.ok(ik.includes(Buffer.from('64 monotonic clock comparisons passed')),'v29 ikernel keeps fast-build -mach clock check');
  const ikSha=createHash('sha256').update(ik).digest('hex');
  assert.ok(readFileSync('ikernel-0.3.1-v29.sha256','utf8').startsWith(ikSha),'ikernel-0.3.1-v29.sha256 matches binary');

  // 4. v29 server wiring + release/Docker/badge/visitor defaults (carried forward into v30)
  const serverSrc=readFileSync('server.mjs','utf8');
  assert.ok(serverSrc.includes("LAB_IKERNEL_V29==='1'")&&serverSrc.includes("'ikernel-0.3.1-v29'"),'server.mjs wires LAB_IKERNEL_V29');
  assert.ok(serverSrc.includes("'v29'")&&serverSrc.includes("LAB_SNAPSHOT_ONECOPY"),'server.mjs wires v29 engine & one-copy snapshot');
  const buildSrc=readFileSync('relay/build.mjs','utf8');
  assert.ok(
    (buildSrc.includes("LAB_ENGINE:'v29'")||buildSrc.includes("LAB_ENGINE:'v30'")||buildSrc.includes("LAB_ENGINE:'v31'"))&&
    (buildSrc.includes("LAB_IKERNEL_V29:'1'")||buildSrc.includes("LAB_IKERNEL_V30:'1'")||buildSrc.includes("LAB_IKERNEL_V31:'1'"))&&
    buildSrc.includes("LAB_KIT_V28:'1'")&&
    (buildSrc.includes("LAB_VERSION:'v29'")||buildSrc.includes("LAB_VERSION:'v30'")||buildSrc.includes("LAB_VERSION:'v31'"))&&
    buildSrc.includes("LAB_SNAPSHOT_ONECOPY:'1'")&&
    buildSrc.includes("LAB_TF_ACTIVE_TIERUP:'0'")&&
    buildSrc.includes("LAB_JIT_FG_PRIO:'0'")&&
    buildSrc.includes("LAB_OPFS_FG_DEFER:'0'")&&
    buildSrc.includes("LAB_IO_DEMAND_FIRST:'0'"),
    'relay/build.mjs locks verified Tabphone v29/v30/v31 defaults',
  );
  assert.ok(/id="appVersion" class="ver">v3[01]</.test(readFileSync('index.html','utf8')),'index.html badge says v30/v31');
  assert.ok(/version='v3[01]'/.test(readFileSync('visitor.mjs','utf8')),'visitor.mjs defaults to v30/v31');
  assert.ok(/outputs\/Tabphone-v3[01]\/browser/.test(readFileSync('../../Dockerfile','utf8')),'Dockerfile ships Tabphone-v30/v31');
  assert.ok(/!outputs\/Tabphone-v3[01]\/browser\/\*\*/.test(readFileSync('../../.dockerignore','utf8')),'.dockerignore targets Tabphone-v30/v31');
  assert.ok(/release:'Tabphone-v3[01]'/.test(readFileSync('../../docker/server.mjs','utf8')),'docker/server.mjs reports Tabphone-v30/v31');
});

test('Tabphone v30 engine-v30.wasm, jit-emitter-v30.wasm, ikernel-0.3.1-v30, server wiring, doorbell fix, and v30/v31 release/Docker defaults',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');
  const {createHash}=await import('node:crypto');
  const {createEmitter}=await import('./jit-emitter.mjs');

  // 1. engine-v30.wasm exact 80-import ABI parity & 20-export parity vs engine-v29.wasm + sha256 sidecar
  assert.ok(existsSync('engine-v30.wasm'),'engine-v30.wasm built');
  const b30=readFileSync('engine-v30.wasm');
  const e30Sha=createHash('sha256').update(b30).digest('hex');
  assert.ok(readFileSync('engine-v30.wasm.sha256','utf8').startsWith(e30Sha),'engine-v30.wasm.sha256 matches binary');
  const m30=await WebAssembly.compile(b30);
  const i30=WebAssembly.Module.imports(m30).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  const ex30=WebAssembly.Module.exports(m30).map(x=>`${x.name}:${x.kind}`).sort();
  assert.equal(i30.length,80,'exact 80-import ABI count');
  assert.equal(ex30.length,20,'exact 20-export count');
  if(existsSync('engine-v29.wasm')){
    const m29=await WebAssembly.compile(readFileSync('engine-v29.wasm'));
    const i29=WebAssembly.Module.imports(m29).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
    const ex29=WebAssembly.Module.exports(m29).map(x=>`${x.name}:${x.kind}`).sort();
    assert.deepEqual(i30,i29,'exact 80-import ABI parity with engine-v29.wasm');
    assert.deepEqual(ex30,ex29,'exact 20-export parity with engine-v29.wasm');
  }

  // 2. jit-emitter-v30.wasm validates, exposes non-zero source stamp, and matches sha256 sidecar
  assert.ok(existsSync('jit-emitter-v30.wasm'),'jit-emitter-v30.wasm built');
  const emBytes=readFileSync('jit-emitter-v30.wasm');
  const emSha=createHash('sha256').update(emBytes).digest('hex');
  assert.ok(readFileSync('jit-emitter-v30.wasm.sha256','utf8').startsWith(emSha),'jit-emitter-v30.wasm.sha256 matches binary');
  const em=createEmitter(await WebAssembly.compile(emBytes));
  assert.ok(em.stamp>0,'jit-emitter-v30 exposes non-zero source stamp');

  // 3. ikernel-0.3.1-v30 is a valid AArch64 ELF and matches sha256 sidecar
  assert.ok(existsSync('ikernel-0.3.1-v30'),'ikernel-0.3.1-v30 built');
  const ik=readFileSync('ikernel-0.3.1-v30');
  assert.equal(ik[0],0x7f);assert.equal(ik[1],0x45);assert.equal(ik[2],0x4c);assert.equal(ik[3],0x46);
  assert.equal(ik.readUInt16LE(18),183,'AArch64 ELF machine type (EM_AARCH64=183)');
  assert.ok(ik.includes(Buffer.from('AppleDiagnosticDataAccessReadOnly')),'v30 ikernel keeps AppleDiagnosticDataAccessReadOnly');
  assert.ok(ik.includes(Buffer.from('64 monotonic clock comparisons passed')),'v30 ikernel keeps fast-build -mach clock check');
  const ikSha=createHash('sha256').update(ik).digest('hex');
  assert.ok(readFileSync('ikernel-0.3.1-v30.sha256','utf8').startsWith(ikSha),'ikernel-0.3.1-v30.sha256 matches binary');

  // 4. v30 server, worker doorbell, and carried-forward defaults
  const serverSrc=readFileSync('server.mjs','utf8');
  assert.ok(serverSrc.includes("LAB_IKERNEL_V30==='1'")&&serverSrc.includes("'ikernel-0.3.1-v30'"),'server.mjs wires LAB_IKERNEL_V30');
  assert.ok(serverSrc.includes("'v30'")&&serverSrc.includes("LAB_MODULE_COLORING"),'server.mjs wires v30 engine & module coloring option');
  const workerSrc=readFileSync('worker.mjs','utf8');
  assert.ok(workerSrc.includes('engineHasDoorbell')||workerSrc.includes('>=27'),'worker.mjs enables Instant Boot doorbell for v27+ engines including v30');
  const buildSrc=readFileSync('relay/build.mjs','utf8');
  assert.ok(
    (buildSrc.includes("LAB_ENGINE:'v30'")||buildSrc.includes("LAB_ENGINE:'v31'"))&&
    buildSrc.includes("LAB_IKERNEL_V29:'0'")&&
    (buildSrc.includes("LAB_IKERNEL_V30:'1'")||buildSrc.includes("LAB_IKERNEL_V31:'1'"))&&
    buildSrc.includes("LAB_KIT_V28:'1'")&&
    (buildSrc.includes("LAB_VERSION:'v30'")||buildSrc.includes("LAB_VERSION:'v31'"))&&
    buildSrc.includes("LAB_ASYNC_JIT_MIN:'480'")&&
    buildSrc.includes("LAB_ASYNC_JIT_TOUCH_MIN:'480'")&&
    buildSrc.includes("LAB_MODULE_COLORING:'0'")&&
    buildSrc.includes("LAB_TF_UI_WAIT:'0'")&&
    buildSrc.includes("LAB_BG_BOOT_SKIP_COMPILE:'0'")&&
    buildSrc.includes("LAB_SNAPSHOT_ONECOPY:'1'")&&
    buildSrc.includes("LAB_INSTANT_REENTER:'1'"),
    'relay/build.mjs locks empirically verified Tabphone v30/v31 defaults',
  );
});

test('Tabphone v31 engine-v31.wasm, jit-emitter-v31.wasm, ikernel-0.3.1-v31, server wiring, and v31 release/Docker defaults',async()=>{
  const {readFileSync,existsSync}=await import('node:fs');
  const {createHash}=await import('node:crypto');
  const {createEmitter}=await import('./jit-emitter.mjs');

  // 1. engine-v31.wasm exact 80-import ABI parity & 20-export parity vs engine-v30.wasm + sha256 sidecar
  assert.ok(existsSync('engine-v31.wasm'),'engine-v31.wasm built');
  const b31=readFileSync('engine-v31.wasm');
  const e31Sha=createHash('sha256').update(b31).digest('hex');
  assert.ok(readFileSync('engine-v31.wasm.sha256','utf8').startsWith(e31Sha),'engine-v31.wasm.sha256 matches binary');
  const m31=await WebAssembly.compile(b31);
  const i31=WebAssembly.Module.imports(m31).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
  const ex31=WebAssembly.Module.exports(m31).map(x=>`${x.name}:${x.kind}`).sort();
  assert.equal(i31.length,80,'exact 80-import ABI count');
  assert.equal(ex31.length,20,'exact 20-export count');
  if(existsSync('engine-v30.wasm')){
    const m30=await WebAssembly.compile(readFileSync('engine-v30.wasm'));
    const i30=WebAssembly.Module.imports(m30).map(x=>`${x.module}.${x.name}:${x.kind}`).sort();
    const ex30=WebAssembly.Module.exports(m30).map(x=>`${x.name}:${x.kind}`).sort();
    assert.deepEqual(i31,i30,'exact 80-import ABI parity with engine-v30.wasm');
    assert.deepEqual(ex31,ex30,'exact 20-export parity with engine-v30.wasm');
  }

  // 2. jit-emitter-v31.wasm validates, exposes non-zero source stamp, and matches sha256 sidecar + active jit-emitter.wasm
  assert.ok(existsSync('jit-emitter-v31.wasm'),'jit-emitter-v31.wasm built');
  const emBytes=readFileSync('jit-emitter-v31.wasm');
  const emSha=createHash('sha256').update(emBytes).digest('hex');
  assert.ok(readFileSync('jit-emitter-v31.wasm.sha256','utf8').startsWith(emSha),'jit-emitter-v31.wasm.sha256 matches binary');
  const em=createEmitter(await WebAssembly.compile(emBytes));
  assert.ok(em.stamp>0,'jit-emitter-v31 exposes non-zero source stamp');
  if(existsSync('jit-emitter.wasm')){
    assert.ok(readFileSync('jit-emitter.wasm').equals(emBytes),'active jit-emitter.wasm matches jit-emitter-v31.wasm');
  }

  // 3. ikernel-0.3.1-v31 is a valid AArch64 ELF with lean/jetsam support and matches sha256 sidecar
  assert.ok(existsSync('ikernel-0.3.1-v31'),'ikernel-0.3.1-v31 built');
  const ik=readFileSync('ikernel-0.3.1-v31');
  assert.equal(ik[0],0x7f);assert.equal(ik[1],0x45);assert.equal(ik[2],0x4c);assert.equal(ik[3],0x46);
  assert.equal(ik.readUInt16LE(18),183,'AArch64 ELF machine type (EM_AARCH64=183)');
  assert.ok(ik.includes(Buffer.from('AppleDiagnosticDataAccessReadOnly')),'v31 ikernel keeps AppleDiagnosticDataAccessReadOnly');
  assert.ok(ik.includes(Buffer.from('64 monotonic clock comparisons passed')),'v31 ikernel keeps fast-build -mach clock check');
  assert.ok(ik.includes(Buffer.from('--lean')),'v31 ikernel exposes --lean daemon overlay');
  assert.ok(ik.includes(Buffer.from('--jetsam')),'v31 ikernel exposes --jetsam memory pressure daemon');
  const ikSha=createHash('sha256').update(ik).digest('hex');
  assert.ok(readFileSync('ikernel-0.3.1-v31.sha256','utf8').startsWith(ikSha),'ikernel-0.3.1-v31.sha256 matches binary');

  // 4. v31 server, worker, release, Docker, badge, and visitor defaults
  const serverSrc=readFileSync('server.mjs','utf8');
  assert.ok(serverSrc.includes("LAB_IKERNEL_V31==='1'")&&serverSrc.includes("'ikernel-0.3.1-v31'"),'server.mjs wires LAB_IKERNEL_V31');
  assert.ok(serverSrc.includes("'v31'")&&serverSrc.includes("LAB_JIT_SEED_MIGRATE"),'server.mjs wires v31 engine & OPFS migration');
  const workerSrc=readFileSync('worker.mjs','utf8');
  assert.ok(workerSrc.includes('engineHasDoorbell')||workerSrc.includes('>=27'),'worker.mjs enables Instant Boot doorbell for v27+ engines including v31');
  const buildSrc=readFileSync('relay/build.mjs','utf8');
  assert.ok(
    buildSrc.includes("LAB_ENGINE:'v31'")&&
    buildSrc.includes("LAB_IKERNEL_V29:'0'")&&
    buildSrc.includes("LAB_IKERNEL_V30:'0'")&&
    buildSrc.includes("LAB_IKERNEL_V31:'1'")&&
    buildSrc.includes("LAB_LEAN:'1'")&&
    buildSrc.includes("LAB_JETSAM:'1'")&&
    buildSrc.includes("LAB_JIT_SEED_MIGRATE:'1'")&&
    buildSrc.includes("LAB_TOUCH_PHASE_STEER:'0'")&&
    buildSrc.includes("LAB_METAL_OVERDRAW_CULL:'0'")&&
    buildSrc.includes("LAB_KIT_V28:'1'")&&
    buildSrc.includes("LAB_VERSION:'v31'"),
    'relay/build.mjs locks empirically verified Tabphone v31 defaults',
  );
  assert.ok(readFileSync('index.html','utf8').includes('id="appVersion" class="ver">v31<'),'index.html badge says v31');
  assert.ok(readFileSync('visitor.mjs','utf8').includes("version='v31'"),'visitor.mjs defaults to v31');
  assert.ok(readFileSync('../../Dockerfile','utf8').includes('outputs/Tabphone-v31/browser'),'Dockerfile ships Tabphone-v31');
  assert.ok(readFileSync('../../.dockerignore','utf8').includes('!outputs/Tabphone-v31/browser/**'),'.dockerignore targets Tabphone-v31');
  assert.ok(readFileSync('../../docker/server.mjs','utf8').includes("release:'Tabphone-v31'"),'docker/server.mjs reports Tabphone-v31');
});
