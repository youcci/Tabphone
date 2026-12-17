// SPDX-License-Identifier: AGPL-3.0-only
import {tuneKernel,stockBudget} from './jit-tuning.mjs';
import {beginModules,moduleStats} from './modules.mjs';
import {exitReason,queueStats} from './diagnostics.mjs';
import {check} from './validate.mjs';
import {Readbacks} from './readbacks.mjs';
import {astcDecoder} from './astc.mjs';
import {collectPadding} from './rows.mjs';
import {waitForReply,traceTransfers} from './mailbox.mjs';
import {checkpoint} from './checkpoint.mjs';
import {createInstaller} from './ipa.mjs';
import {fetchRoutes} from './vendor/js/core/net-fetch.ts';
import {networkSetup,publicRoutes} from './public-data.mjs';
import {relayNetwork} from './relay-net.mjs';
import ipaScript from './install-ipa.py';
import publicAdapter from './ipa-public.py';
import {block,readAhead,parallelReads} from './disks.mjs';
import {calibrate} from './touch-clock.mjs';
import {connect} from './session.mjs';
import {createKernel} from './vendor/js/web.ts';
import {activityLog} from './activity.mjs';
import {cpuCounters} from './kw-counters.mjs';
import {profiledKernel,snapshot} from './profile.mjs';
import {LocalDisks} from '../Vetro/web/node/page-disk.mjs';
import {instantiate,Machine,DEV} from '../Vetro/web/node/vetro.mjs';
import {setupMetalDisk,runMetal,metalFlags} from '../app/guest-metal.mjs';

const reader=new FileReaderSync(), decode=new TextDecoder();
const read=f=>new Uint8Array(reader.readAsArrayBuffer(f));
const emit=(type,value)=>postMessage({type,value,time:performance.now()});
const fail=err=>emit('error',String(err)+' '+(err?.stack||''));
self.addEventListener('unhandledrejection',e=>fail(e.reason));
let text='', pending, write, systemLog=false, foundationMarks;
function output(bytes){
  const part=decode.decode(bytes,{stream:true});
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
async function start({files,backend,binaries,rounds,system,trace,alternate,publicData}){
  const online=system&&backend==='unkernel'&&publicData===true;
  const [image,root,data]=files;
  if(!['unkernel','vetro'].includes(backend)||system&&backend!=='unkernel') throw Error('Unexpected backend');
  if(!Number.isInteger(rounds)||rounds<1||rounds>20) throw Error('Bad round count');
  for(const file of [root,data]){
    if(new DataView(read(file.slice(1080,1082)).buffer).getUint16(0,true)!==0xef53)throw Error('Missing ext4 metadata');
  }
  systemLog=system||trace;
  const gpuLog=[];
  const io={reads:0,ms:0};
  const timed=file=>{
    const t=performance.now(),block=read(file);
    io.reads++;io.ms+=performance.now()-t;
    return block;
  };
  const disks=new LocalDisks([null,root,data],LAB_TELEMETRY&&system?timed:read,1024);
  if(system&&LAB_READ_AHEAD)readAhead(disks,io);
  const uk=backend==='unkernel',mem=system?LAB_SYSTEM_MIB:2048;
  let live=false;
  const gpu=await setupMetalDisk(disks,binaries.kit,binaries.record,binaries.compiler,s=>{if(systemLog)emit('gpu',s);if(!live)gpuLog.push(s);});
  if(system)gpu.astcDecoder=astcDecoder(binaries.astc);
  if(system&&LAB_ROWS)gpu.collectPadding=collectPadding;
  if(uk&&LAB_BATCH)gpu.submitBatch=true;
  if((LAB_TELEMETRY||LAB_MODULE_KIB)&&system)beginModules(LAB_MODULE_KIB*1024,LAB_SHARE,LAB_WORDS,LAB_PHASE);
  if(LAB_TELEMETRY&&system){
    gpu.profile={receivedBytes:0,sentBytes:0,reusedBytes:0,runMs:0,commandMs:0,submissions:0,encodeMs:0,uploadMs:0,waitMs:0,writebackMs:0};
    if(LAB_TIMELINE)traceTransfers(gpu.link);
    gpu.profile.astc=gpu.gpu.features.has('texture-compression-astc');
    const t=performance.now();
    setInterval(()=>console.log('LABMETRICS '+JSON.stringify({ms:performance.now()-t,io,jit:moduleStats(LAB_CPUS),
      gpu:gpu.profile,frames:gpu.display?.sequence,relay:queueStats(gpu),input:gpu.inputStats})),2000);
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
  let vm,open,phase='running',saved,push;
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
  function attach(current){
    connect(current,gpu,emit,input=>{push=input;phase='running';},touchClock).catch(err=>{
      if(current===vm&&phase!=='saving'&&phase!=='saved')fail(err);
    });
  }
  async function control({data}){
    if(data.type!=='input')return;
    if(data.ipa&&installer){
      await installer.request(phase==='running'&&push?vm:null,data.ipa);
      return;
    }
    if(data.checkpoint==='resume'&&phase==='saved'){
      phase='restoring';
      touchClock=null;
      vm=await open(saved);
      saved=null;
      watch(vm);
      attach(vm);
    }else if(phase==='running'&&push){
      if(data.checkpoint==='save'){
        phase='saving';
        try{
          if(installer.busy)throw Error('Wait for the app installer to finish');
          if(!push.idle())throw Error('Wait for the gesture to finish');
          saved=await checkpoint(vm,gpu);
        }catch(e){
          phase='running';
          emit('refused',e.message);
          return;
        }
        phase='saved';
        vm=push=null;
        emit('saved',saved.memory.byteLength);
      }else push(data);
    }
  }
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
    const devices=[block(disks,2,data.size),block(disks,1,root.size),block(disks,0,3*2**30)];
    if(system&&LAB_PARALLEL_IO){
      parallelReads(devices[0],disks,2,io,LAB_READ_AHEAD);
      parallelReads(devices[1],disks,1,io,LAB_READ_AHEAD);
    }
    if(system&&LAB_ASYNC)waitForReply(devices[2],gpu.link);
    open=restore=>bootKernel({kernel,restore,initrd:null,cpus:system?LAB_CPUS:1,memoryMiB:mem,memoryFallbackMiB:[],
      disks:devices,
      net:!online?undefined:LAB_RELAY?relayNetwork(status=>emit('network',status)):
        fetchRoutes(undefined,publicRoutes(status=>emit('network',status))),
      cmdline:'console=hvc0 root=/dev/wdb ro rootfstype=ext4 init=/bin/sh random.trust_cpu=on',
      onOutput:output});
    vm=await open();
    if(vm.stats().cpus!==(system?LAB_CPUS:1)||vm.memoryMiB!==mem)throw Error('CPU or memory configuration mismatch');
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
  live=true;
  if(system){
    if(LAB_STAMPS&&!alternate){
      touchClock=await calibrate(()=>until(/LABUPTIME=[^\r\n]*[\r\n]/,
        'read -r up rest </proc/uptime; echo "LABUPTIME=$up"'));
      emit('tty',touchClock?'[Panel] Touch clock uncertainty '+touchClock.uncertainty.toFixed(2)+' ms\n':
        '[Panel] Touch clock unavailable, using arrival times\n');
    }
    await run('kwbox',extra);
    await run('vsock',`/tmp/kwbox tty serve &
cat /proc/meminfo | head; cat /sys/devices/system/cpu/online`);
    // Occasional snapshots during boot distinguish memory pressure from
    // waiting on a WebGPU pipeline. Keep this out of both timing guests.
    write(`( for n in $(seq 1 24); do sleep 30
      awk '/MemAvailable:/{print "[VM] Available RAM", int($2/1024), "MiB"}' /proc/meminfo
      ps -eo pcpu=,rss=,comm= --sort=-pcpu 2>/dev/null | head -5
      ${LAB_PROFILE?'ps -eo state=,comm=,wchan= | grep -E "SpringBoard|MobileTimer|Preferences|backboardd|metal-link"':''}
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
    const cmd=(LAB_LATENCY&&!alternate?'taskset 2 ':'')+'ikernel --root /data/root '+metalFlags+
      (LAB_TIMELINE?' --log frames':'')+(LAB_REDUCED?' --phone-display 780x1688@2':'')+
      ' --refresh '+LAB_REFRESH+' --panel-port 27042'+layers+paths+
      ' --guest-env CA_DISABLE_COMPRESSED_CG_IMAGES=1 /sbin/launchd; echo BOOTEXIT=$?';
    const msg=await until(/panel link on|BOOTEXIT=/,cmd);
    if(msg.includes('BOOTEXIT='))throw Error('launchd exited');
    self.onmessage=e=>control(e).catch(fail);
    attach(vm);
    return;
  }
  emit('done',backend);
}
self.onmessage=e=>start(e.data).catch(fail);
