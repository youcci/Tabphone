import {setupMetalDisk,runMetal,metalFlags} from './guest-metal.mjs';
import {MetalDisplay} from './metal-display.mjs';
import {translationStats} from './metal-pipeline.mjs';
import {Motion} from './motion.mjs';
const motion=new Motion();
import {makeSlot} from '../Vetro/web/node/blend.mjs';
import {readSwap} from './swap.mjs';
import {LocalDisks} from '../Vetro/web/node/page-disk.mjs';
import {saveVM,restoreVM,readConfig} from './checkpoint.mjs';
import {instantiate, Machine, DEV} from '../Vetro/web/node/vetro.mjs';
import {Panel, PanelInput, swipeUp, BootWake, displayOptions} from './panel.mjs';

const send = (message, transfer=[]) => self.postMessage(message, transfer);
const reader = new FileReaderSync();
const decoder = new TextDecoder();
const channel=new MessageChannel();
let queued=false;
channel.port1.onmessage=()=>{queued=false;slice();};
function schedule(){
  if(!queued){queued=true;channel.port2.postMessage(0);}
}
const read = file => new Uint8Array(reader.readAsArrayBuffer(file));
const state = label => send({type:'phase', label});
let panelReady=false, connected=false, compact=false;
let virtualGPU=false,metalStarted=false,glassVerified=false,metal;
let cpus=1,epoch,coreURL,transitioning=false;
// The full boot needs the kernel and common frameworks translated early.
// A restore can limit cold compilation while background services wake up.
let jitOptions;
const bootSpeed=()=>cpus===1?48:16;
const inputSpeed=()=>cpus===1?16:4;
let switchingClock=false;
let files, machine, disks, ram, mode, booted=false, prepared=false, live=false;
let blendSlots=[],swaps,direct=false,lastCounts=0n,hadSwap=false;
let duplicateUntil=0;
let paused=false, socket, panel, retryAt=0, tail='';
const events=new PanelInput(),wake=new BootWake();
let interactive=false,pendingInput=null,fastUntil=0;
function onDisplay(message,transfer){
  if(!wake.cancelled)wake.observe(message,Number(machine.guestNs)/1e9);
  if(message.type==='frame'){
    // A real refresh always wins on reconnect or fallback. Limit the
    // lifetime of any unconfirmed layer state even on a static screen.
    duplicateUntil=message.command==='SwapEnd'?performance.now()+1000:0;
    message.rebase=motion.swap(message);
  }else if(message.type==='power')duplicateUntil=0;
  send(message,transfer);
}
let lastTime=0, lastSteps=0, log='', lastLog=0, finished=false;
function logNow() {
  if (log) send({type:'log', text:log});
  log=''; lastLog=performance.now();
}
function finish(error) {
  finished=true;
  logNow();
  send({type:'end', error:error?.message || String(error || '')});
}
// One guest-local packet teaches the virtual switch the guest MAC before the panel connects.
const init = `export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root IDROID_PANEL_BIND=0.0.0.0
mount -t proc proc /proc && mount -t sysfs sysfs /sys
for p in /tmp /run /var/log /var/tmp /root; do mount -t tmpfs tmpfs "$p"; done
mkdir -p /dev/shm /dev/pts
mount -t tmpfs tmpfs /dev/shm
mount -t devpts devpts /dev/pts
ip link set lo up
ip link set eth0 up
ip address add 10.0.2.15/24 dev eth0
busybox ping -c1 -W1 10.0.2.2 >/dev/null || echo "Virtual link unavailable"
if mount -t ext4 -o noatime,commit=120 /dev/vda /data && test -x /data/root/sbin/launchd; then echo WEB-GUEST-READY; else echo WEB-DISK-ERROR; fi
`;
function guest(line) {
  // A serial TTY echoes all input until stty has executed.
  machine.consoleWrite(line+'\n');
}
function startProgram() {
  prepared = true;
  if(virtualGPU&&!metalStarted){
    // The conformance process starts the parallel workers before launchd.
    // Set the sustained interactive clock now, while it is still legal to
    // change it. Keep the warm workers through the first gesture.
    if(mode==='boot'&&cpus>1&&!machine.setSpeed(inputSpeed()))
      throw Error('Could not set the Metal guest clock');
    state('Testing guest Metal');
    guest(runMetal);
    return;
  }
  const prefix='ikernel --root /data/root '+(virtualGPU?metalFlags:'');
  if (mode === 'boot') {
    state('Starting launchd');
    if(virtualGPU)guest('test -b /dev/vdc1 && mkswap /dev/vdc1 && swapon /dev/vdc1 || echo WEB-SWAP-UNAVAILABLE');
    else guest('if [ "$(cat /sys/block/vdc/serial)" = vetro-disk0 ]; then mkswap /dev/vdc && swapon /dev/vdc; fi');
    if(!machine.parallel)machine.setSpeed(bootSpeed());
    guest('echo 15000 > /proc/sys/vm/dirty_expire_centisecs; echo 3000 > /proc/sys/vm/dirty_writeback_centisecs');
    // A shell loop here becomes part of every saved VM. Use one process
    // snapshot per startup pass and stop once the display services have
    // their priority, even if a guest never produces a user gesture.
    const priorities=[
      '( remaining=36; while [ "$remaining" -gt 0 ] && sleep 5; do remaining=$((remaining-1));',
      `pending=$(ps -eo pid=,ni=,comm= | awk '$1 ~ /^[0-9]+$/ &&`,
      '$3 ~ /^(SpringBoard|backboardd|runningboardd|iconservicesage|lsd|containermanage|cfprefsd|notifyd|logd|launchd)$/',
      '{if ($2==0) print $1; if ($2<0) ready[$3]=1}',
      `END {if (ready["SpringBoard"] && ready["backboardd"]) exit 1}'); ready=$?;`,
      'if [ -n "$pending" ]; then renice -n -5 -p $pending >/dev/null 2>&1; fi;',
      'if [ "$ready" = 1 ]; then break; fi; done; echo "[vm] Startup priority scan finished." ) &'
    ];
    guest(priorities.join(' '));
    guest(prefix+displayOptions(compact)+' --panel-port 27042 --guest-env CA_DISABLE_ASYNCHRONOUS=1 --guest-env CA_DISABLE_COMPRESSED_CG_IMAGES=1 /sbin/launchd; echo WEB-EXIT=$?');
  } else {
    state('Running iOS tools');
    guest('echo "[iOS] /bin/df -h"; '+prefix+'/bin/df -h; echo WEB-DF=$?');
    guest('echo "[iOS] /usr/bin/vm_stat"; '+prefix+'/usr/bin/vm_stat; echo WEB-EXIT=$?');
  }
}
function parseSerial(str) {
  log+=str;
  tail=(tail+str).slice(-4096);
  if(virtualGPU&&metalStarted&&/backboardd[^\n]*Metal failed to build render pipeline/.test(tail)){
    throw Error('The system compositor needs an unsupported Metal pipeline. Turn off Experimental Metal to boot.');
  }
  if (/Kernel panic - not syncing/.test(tail)) throw Error('Guest kernel panic. Check the console.');
  if (!booted && tail.includes('# ')) {
    booted=true;
    state('Mounting disks');
    guest('stty -echo; echo WEB-SET$((20+1))');
  } else if (!prepared && tail.includes('WEB-SET21')) {
    tail=''; guest(init);
  } else if (!prepared && tail.includes('WEB-DISK-ERROR')) {
    throw Error('The prepared iOS system was not found. Check the three Carryseed files.');
  } else if (!prepared && tail.includes('WEB-GUEST-READY')) {
    tail=''; startProgram();
  }
  if(virtualGPU&&!metalStarted&&tail.includes('Metal: QuartzCore glass verified'))glassVerified=true;
  if(virtualGPU&&!metalStarted&&tail.includes('METAL-READY')){
    if(!glassVerified)throw Error('Missing GPU readback verification');
    metalStarted=true;tail='';
    if(mode==='metal'){state('Guest Metal verified');finish();return;}
    startProgram();
  }
  if (mode === 'boot' && !live && tail.includes('Darwin Bootstrapper Version')) {
    live=true;
    state('launchd running');
  }
  if (live && tail.includes('panel link on')) panelReady=true;
  const done=tail.match(/WEB-EXIT=(\d+)/);
  if (done) {
    if (mode==='boot') throw Error('launchd stopped with status '+done[1]);
    if (done[1]!=='0' || (mode!=='metal'&&!tail.includes('WEB-DF=0'))) throw Error('An iOS tool failed. See the console output.');
    state('Tools completed');
    finish();
  }
}
function pumpPanel(sec) {
  if (!socket) {
    if (sec < retryAt) return;
    socket=machine.connectGuest(27042);
    panel=new Panel(onDisplay);
    if(metal?.display)events.push({hostPictures:false,delay:0});
  }
  const status=socket.state();
  if (!connected && status.state==='Open') { connected=true; log+='\n[vm] Display link connected.\n'; }
  if (status.readable) socket.receiveInto(bytes=>panel.feed(bytes));
  if (status.state==='Closed'||status.state==='Unknown'||status.guestEof) {
    socket.release(); socket=null; connected=false; retryAt=sec+0.65; events.clear();
    return;
  }
  if(status.state==='Open'){
    if(wake.due(sec)){
      events.push({key:48,down:true,delay:.08});
      events.push({key:48,down:false});
      log+='[vm] Waking the display after startup.\n';
    }
    events.pump(socket,sec);
  }
}
// The parallel clock advances faster when some cores sleep. Count the
// instructions actually run, including across worker pause and resume.
let serialSteps;
function executed(){
  if(serialSteps!==undefined)return serialSteps+Number(machine.parallelSteps);
  return Number(machine.steps)-(machine.perf()?.wfiSteps||0);
}
// Opt-in local diagnostics. One machine owns this dedicated worker.
// JIT counters describe the coordinator core. Steps cover all cores.
// Command-buffer intervals can overlap machine.run() and are not GPU timestamps.
let profile,lastReport=0;
function stats() {
  const now=performance.now();
  if (now-lastTime<500) return;
  if(direct){
    const c=swaps.vetro_swap_counts();
    if(c!==lastCounts){
      log+='[display] SwapEnd '+(c>>32n)+', panel fallback '+(c&0xffffffffn)+'\n';
      const b=swaps.vetro_blend_counts();
      const cache=swaps.vetro_tile_reuse();
      log+='[render] '+(b>>32n)+' WebGPU, '+(b&0xffffffffn)+' Wasm, '+(cache>>32n)+' cached draws ('+(cache&0xffffffffn)+' pixels)\n';
      const composite=swaps.vetro_composite_pixels();
      if(composite)log+='[composite] '+(composite>>32n)+' modulated, '+(composite&0xffffffffn)+' masked pixels in Wasm\n';
      const luma=swaps.vetro_luma_pixels();
      if(luma)log+='[luma] '+(luma>>32n)+' WebGPU table pixels, '+(luma&0xffffffffn)+' Wasm table pixels\n';
      const merge=swaps.vetro_merge_pixels();
      if(merge)log+='[merge] '+(merge>>32n)+' WebGPU table pixels, '+(merge&0xffffffffn)+' Wasm table pixels\n';
      const distance=swaps.vetro_distance_pixels();
      if(distance)log+='[corners] '+(distance>>32n)+' Wasm pixels, '+(distance&0xffffffffn)+' reused\n';
      lastCounts=c;
    }
  }
  const steps=executed();
  if(profile&&now-lastReport>=2000){
    lastReport=now;
    console.debug('[Tabphone profile] '+JSON.stringify({
      ms:Math.round(now),steps,serial:metal?.link?.serial,disk:disks.bytesRead,
      ...profile,...swaps?.jitEngine?.stats,...machine.jitStats()
    }));
  }
  const mips=Math.max(0,Math.round((steps-lastSteps)/(now-lastTime)/1000));
  lastTime=now;lastSteps=steps;
  send({type:'metrics', mips, steps, seconds:Number(machine.guestNs)/1e9,
        read:disks.bytesRead, dirty:disks.dirty});
}
function slice() {
  if (paused || finished || transitioning) return;
  try {
    // A long cold boot benefits from bigger batches. During interaction
    // poll the virtual panel more often, including between stroke samples.
    const now=performance.now();
    const active=now<fastUntil || events.queue.length>0 || events.partial;
    const until=now+(virtualGPU?4:active?4:panelReady?16:64);
    // A parallel quantum is shared by all four cores. Very short
    // quanta repeatedly park the other workers at the clock horizon.
    const budget=machine.parallel&&panelReady?(active?240000:1400000):
      active?80000:panelReady?300000:1000000;
    do {
      // The relay is synchronous inside the guest. While it has an
      // outstanding transaction, yield to the WebGPU promises as soon as
      // the guest posts a reply rather than waiting out the whole slice.
      const link=metal?.link,serial=link?.serial;
      const start=profile?performance.now():0;
      const result=machine.run(link?.active?Math.min(budget,120000):budget);
      if(profile)profile.runMs+=performance.now()-start;
      const output=machine.consoleRead();
      if (output.length) parseSerial(decoder.decode(output,{stream:true}));
      if (finished) return;
      if (result!=='Budget' && result!=='Idle') throw Error('Machine stopped · '+result);
      if (panelReady) pumpPanel(Number(machine.guestNs)/1e9);
      if (result==='Idle'||serial!==link?.serial||(pendingInput&&Atomics.load(pendingInput,0)>0)) break;
    } while (performance.now() < until);
    if(direct&&panel){
      const geometry=motion.take(swaps);
      const command=readSwap(swaps,panel,performance.now()<duplicateUntil);
      if(geometry&&!command){
        geometry.seconds=Number(machine.guestNs)/1e9;
        send(geometry);
      }
      if(command){
        hadSwap=true;
        onDisplay(command,command.backdrop?[command.pixels,command.backdrop]:[command.pixels]);
      }
    }
    stats();
    if (performance.now()-lastLog>120 || log.length>32768) logNow();
    if(prepared&&cpus>1&&!machine.parallel){
      transitioning=true;
      startCores().then(()=>{transitioning=false;schedule();}).catch(finish);
    }else schedule();
  } catch(e) {finish(e);}
}
async function startCores(){
  if(!paused&&cpus>1&&!machine.parallel){
    serialSteps??=executed();
    await machine.startParallel({blendSlots,jit:jitOptions,workerUrl:coreURL,budget:400000});
    log+='[vm] Running '+cpus+' parallel ARM64 cores.\n';
  }
}
async function boot(data) {
  if(data.profile)profile={receivedBytes:0,sentBytes:0,reusedBytes:0,runMs:0,commandMs:0,submissions:0,encodeMs:0,uploadMs:0,waitMs:0,writebackMs:0};
  pendingInput=data.pendingInput;
  compact=!!data.compact; mode=data.mode; ram=mode==='boot'?2688:1024;
  state('Loading Wasm');
  const saved=data.resume?readConfig(data.resume,read):null;
  epoch=saved?.epoch??Math.floor(Date.now()/1000);
  cpus=saved?.cpus??data.cpus;
  // Keep the full code budget across all cores. A resumed system can
  // otherwise evict UI code in the middle of bringing an app forward.
  jitOptions=cpus===1 ? {threshold:192,batch:24} :
    saved ? {threshold:96,batch:24} : {threshold:64,batch:48};
  if(cpus>1){
    if(!data.core||!self.crossOriginIsolated)throw Error('This multi-core checkpoint requires the Mac launcher.');
    coreURL=URL.createObjectURL(new Blob([data.core],{type:'text/javascript'}));
  }
  files=data.files;
  const [kernel,root,disk]=files;
  virtualGPU=mode==='metal'||(mode==='boot'&&!!data.archive&&!data.resume);
  // Keep the common framework pages resident while boot streams assets.
  disks=new LocalDisks([null,root,disk],read,virtualGPU&&cpus>1?2048:1024);
  if(cpus>1 && data.compute)blendSlots=Array.from({length:cpus},makeSlot);
  const {exports}=await instantiate(data.wasm,{disks,blendSlot:blendSlots[0],jitBudget:(cpus>1?288:144)*1024*1024});
  if(cpus>1)swaps=exports;
  exports.vetro_carryseed_pacga(+(mode==='boot'));
  machine=new Machine(exports,{devices:DEV.NET, ramSize:BigInt(ram)<<20n, nowSecs:BigInt(epoch),cpus});
  if(mode==='boot'||mode==='metal')machine.addPageDisk(3*2**30,0);
  if(virtualGPU){
    metal=await setupMetalDisk(disks,data.archive,data.record,data.compiler,s=>{log+='[GPU] '+s+'\n';});
    if(profile)metal.profile=profile;
    metal.gpu.lost.then(()=>{if(!finished)finish(Error('Virtual Metal lost its WebGPU device. Restart the guest.'));});
  }
  const image=read(kernel);
  if(new DataView(image.buffer).getUint32(56,true)!==0x644d5241) throw Error('Image is not an ARM64 Linux kernel.');
  for(const [index,file] of [[1,root],[2,disk]]){
    const sig=read(file.slice(1080,1082));
    if(sig[0]!==0x53||sig[1]!==0xef) throw Error(file.name+' is not an ext4 filesystem.');
    machine.addPageDisk(file.size,index,index===1);
  }
  machine.loadLinux(image,null,'console=ttyAMA0 earlycon=pl011,0x9000000 root=/dev/vdb ro rootfstype=ext4 init=/bin/sh random.trust_cpu=on');
  let hot;
  if(data.resume && mode==='boot') {
    state('Restoring checkpoint');
    const config=restoreVM(machine,disks,files,data.resume,read,bytes=>{hot=bytes;});
    compact=config.compact;
    wake.cancelled=true;
    // Early TAB2 saves predate the interactive marker.
    interactive=config.interactive??(config.panelReady&&Number(machine.guestNs)/1e9>=50);
    booted=live=prepared=true;
    panelReady=config.panelReady;
    state('Resumed system');
    if(cpus>1)serialSteps=0;
    lastSteps=executed();
    log+='[vm] Restored checkpoint at '+(Number(machine.guestNs)/1e9).toFixed(2)+' s.\n';
  } else state('Booting Linux');
  send({type:'config',cpus,compact,blendSlots});
  machine.setJit(jitOptions.threshold,jitOptions.batch);
  if(hot)machine.jitSeed(hot);
  if(saved){
    // Give services time to start before their deadlines. For a checkpoint
    // of an already interactive phone, advance animations and timers faster.
    machine.setSpeed(interactive ? inputSpeed() : bootSpeed());
    await startCores();
  }
  lastTime=performance.now();
  slice();
}
async function exclusive(action){
  transitioning=true;
  try {
    if(machine?.parallel)await machine.stopParallel();
    action();
    if(prepared)await startCores();
    transitioning=false;
    if(!paused)schedule();
  }catch(e){finish(e);}
}
let changes=Promise.resolve();
self.onmessage=({data})=>{
  if(data.type==='direct'&&swaps){
    swaps.vetro_backdrop_enable(+(data.enabled&&data.glass));
    if(direct===!!data.enabled)return;
    motion.reset();
    duplicateUntil=0;
    direct=!!data.enabled;
    swaps.vetro_swap_enable(+direct);
    if(metal&&mode==='boot'){
      metal.display=direct?new MetalDisplay(compact?780:1170,compact?1688:2532,(frame,transfer)=>{
        hadSwap=true;
        onDisplay(frame,transfer);
      }):null;
      if(socket)events.push({hostPictures:!direct,delay:0});
    }
    if(!direct&&hadSwap&&socket){
      // A panel client caches its last image hash. Reconnect after GPU
      // loss so a return to the original image is never suppressed.
      socket.release();socket=null;connected=false;events.clear();
      hadSwap=false;
    }
    return;
  }
  if(data.type==='recycle'){panel?.recycle(data.pixels);return;}
  if(data.type==='start') boot(data).catch(finish);
  if(data.type==='checkpoint' && machine && mode==='boot'){
    changes=changes.then(()=>exclusive(()=>{
      try{
        if(virtualGPU)throw Error('Live Metal resources cannot be saved');
        if(!live)throw Error('Wait until launchd is running to create a checkpoint.');
        if(socket){socket.release();socket=null;connected=false;events.clear();}
        const blob=saveVM(machine,disks,files,{compact,panelReady,cpus,epoch,interactive});
        send({type:'saved',blob});
      }catch(error){send({type:'saved',error:String(error)});}
      lastTime=performance.now();lastSteps=executed();
    }));
  }
  if(data.type==='pause') {
    changes=changes.then(()=>exclusive(()=>{
      paused=data.value;
      if(machine){lastTime=performance.now();lastSteps=executed();}
    }));
  }
  if(data.type==='input') {
    if(pendingInput)Atomics.sub(pendingInput,0,1);
    if(!socket||paused||finished||(transitioning&&!switchingClock))return;
    if(metal&&(data.phase===0||data.swipe||data.down)){
      const {gathers,spans}=metal.link;
      log+='[GPU] '+translationStats(metal)+', gathered '+spans+' reads in '+gathers+' requests\n';
    }
    fastUntil=performance.now()+1200;
    wake.cancelled=true;
    const begin=!interactive;
    interactive=true;
    if(data.swipe)swipeUp(events);
    else events.push(data);
    // A cold boot uses a slower virtual clock so services meet their
    // startup deadlines. Apply the same rate as a resumed phone at the
    // first input. setSpeed needs stopped cores. Buffer the rest of the
    // stroke until the workers are back, preserving guest-time spacing.
    if(switchingClock)return;
    if(begin&&machine.speed!==inputSpeed()){
      switchingClock=true;
      changes=changes.then(()=>exclusive(()=>{
        if(!machine.setSpeed(inputSpeed()))throw Error('Could not switch the guest clock');
        jitOptions={threshold:96,batch:24};
        log+='[vm] Switched to the interactive clock.\n';
      })).finally(()=>{switchingClock=false;});
      return;
    }
    // Hand the first packet to the socket before running more guest code.
    try{
      if(connected)events.pump(socket,Number(machine.guestNs)/1e9);
    }catch(error){finish(error);}
  }
};
