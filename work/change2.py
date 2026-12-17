from pathlib import Path
p=Path('app/worker.mjs')
s=p.read_text()
s="""import {LocalDisks} from '../Vetro/web/node/page-disk.mjs';
import {saveVM,restoreVM} from './checkpoint.mjs';
"""+s
s=s.replace('let dataIndex, machine, disks, ram, mode','let files, machine, disks, ram, mode')
s=s.replace('const blockSize = 128 * 1024;',"""const channel=new MessageChannel();
let queued=false, profileAt=0;
channel.port1.onmessage=()=>{queued=false;slice();};
function schedule(){
  if(!queued){queued=true;channel.port2.postMessage(0);}
}""")
s=s.replace('mount -t ext4 /dev/vda /data','mount -t ext4 -o noatime,commit=120 /dev/vda /data')
s=s.replace('machine.setSpeed(32);','''machine.setSpeed(56);
    guest('echo 15000 > /proc/sys/vm/dirty_expire_centisecs; echo 3000 > /proc/sys/vm/dirty_writeback_centisecs');''')
a=s.index("    guest('(while sleep 5;");b=s.index('    const display=',a)
s=s[:a]+'''    guest('(while sleep 5; do echo "[vm] $(ls -d /proc/[0-9]* |wc -l) tasks, $(grep MemAvailable /proc/meminfo)"; ps -eo pid=,ni=,comm= | awk \\'$3 ~ /^(SpringBoard|backboardd|runningboardd|iconservicesage|lsd|containermanage|cfprefsd|notifyd|logd|launchd)$/ && $2==0 {print $1}\\' | xargs -r renice -n -5 -p >/dev/null; ps -eo pid,ni,stat,time,comm --sort=-time | head -10; done) &');
'''+s[b:]
s=s.replace('--guest-env CA_DISABLE_ASYNCHRONOUS=1 /sbin/launchd','--guest-env CA_DISABLE_ASYNCHRONOUS=1 --guest-env CA_DISABLE_COMPRESSED_CG_IMAGES=1 /sbin/launchd')
s=s.replace('read:bytesRead, dirty:machine.diskStats(dataIndex).dirtyClusters*4096','read:disks.bytesRead, dirty:disks.dirty')
s=s.replace("  send({type:'metrics'", """  if(now-profileAt>30000){
    const j=machine.jitStats();
    if(j)console.info('[perf]',JSON.stringify({steps,jit:j.jitSteps,modules:j.modules,resets:j.resets,evictions:j.evictions,bytes:j.wasmBytes,seconds:Number(machine.guestNs)/1e9,read:disks.bytesRead,dirty:disks.dirty}));
    profileAt=now;
  }
  send({type:'metrics'""")
a=s.index("      if (result==='Blocked')");b=s.index("if (result!=='Budget'",a)
s=s[:a]+'      '+s[b:]
s=s.replace("timer=setTimeout(slice,0);","schedule();")
a=s.index("  const {exports}=await");b=s.index("  lastTime=performance.now();",a)
s=s[:a]+"""  files=data.files;
  const [kernel,root,disk]=files;
  disks=new LocalDisks([null,root,disk],read);
  const {exports}=await instantiate(data.wasm,{disks,jitBudget:144*1024*1024});
  machine=new Machine(exports,{devices:DEV.NET, ramSize:BigInt(ram)<<20n, nowSecs:BigInt(Math.floor(Date.now()/1000))});
  if(mode==='boot')machine.addPageDisk(3*2**30,0);
  const image=read(kernel);
  if(new DataView(image.buffer).getUint32(56,true)!==0x644d5241) throw Error('Image is not an ARM64 Linux kernel.');
  for(const [index,file] of [[1,root],[2,disk]]){
    const sig=read(file.slice(1080,1082));
    if(sig[0]!==0x53||sig[1]!==0xef) throw Error(file.name+' is not an ext4 filesystem.');
    machine.addPageDisk(file.size,index,index===1);
  }
  machine.loadLinux(image,null,'console=ttyAMA0 earlycon=pl011,0x9000000 root=/dev/vdb ro rootfstype=ext4 init=/bin/sh random.trust_cpu=on');
  if(data.resume && mode==='boot') {
    state('Restoring checkpoint');
    const config=restoreVM(machine,disks,files,data.resume,read);
    compact=config.compact;
    booted=live=prepared=true;
    panelReady=config.panelReady;
    state('Resumed system');
    lastSteps=Number(machine.steps);
    log+='[vm] Restored checkpoint at '+(Number(machine.guestNs)/1e9).toFixed(2)+' s.\\n';
  } else state('Booting Linux');
  machine.setJit(64,48);
"""+s[b:]
s=s.replace("  if(data.type==='pause') {","""  if(data.type==='checkpoint' && machine && mode==='boot'){
    try{
      if(!live)throw Error('Wait until launchd is running to create a checkpoint.');
      if(socket){socket.release();socket=null;connected=false;events=[];}
      const blob=saveVM(machine,disks,files,{compact,panelReady});
      send({type:'saved',blob});
    }catch(error){send({type:'saved',error:String(error)});}
    lastTime=performance.now();lastSteps=Number(machine.steps);
  }
  if(data.type==='pause') {""")
s=s.replace("lastSteps=Number(machine.steps);slice();","lastSteps=Number(machine.steps);schedule();")
p.write_text(s)
