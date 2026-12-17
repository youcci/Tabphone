import {instantiate,Machine,DEV} from './Vetro/web/node/vetro.mjs';
import fs from 'node:fs';
const path='/Applications/Carryseed.app/Contents/Resources/vm/';
const disks=[path+'rootfs.img',process.env.HOME+'/Library/Application Support/Carryseed/data.img'].map(name=>fs.openSync(name,'r'));
const {exports:x}=await instantiate(fs.readFileSync('Vetro/target/wasm32-unknown-unknown/release/vetro_wasm.wasm'));
const m = new Machine(x,{cpus:Number(process.env.CPUS||1),ramSize:BigInt(process.env.RAM||1024)<<20n,devices:DEV.NET, nowSecs:BigInt(Math.floor(Date.now()/1000))});
const chunk=128*1024;
for(let i=0;i<2;i++)m.addDisk(fs.fstatSync(disks[i]).size,{blockSize:chunk,maxBlocks:400,readOnly:i===0});
m.loadLinux(fs.readFileSync(path+'Image'),null,'console=ttyAMA0 earlycon=pl011,0x9000000 root=/dev/vdb ro rootfstype=ext4 init=/bin/sh random.trust_cpu=on nokaslr');
m.setJit(32,32);
let t=Date.now(),last=t,log='',sent=false;
let sock, pkt=false, count=0;
for(;;) {
 const result=m.run(1000000);
 const b=Buffer.from(m.consoleRead()).toString();
 if(b){process.stdout.write(b);log=(log+b).slice(-4096)}
 if(log.includes('Kernel panic'))break; if(!sent && log.includes('# ')){sent=true;m.setSpeed(Number(process.env.SPEED||12));m.consoleWrite(fs.readFileSync(process.env.TEST||'guest.sh','utf8')+'\n')}
 if(!sock&&log.includes('TEST-2053')){sock=m.connectGuest(27042)}
 if(sock){
  const state=sock.state()
  if(count++%100===0)console.log(state.state,Number(m.guestNs)/1e9);if(count===101)m.consoleWrite('ip -s link show eth0; cat /proc/net/tcp; ip neigh\n')
  if(state.state==='Open'&&!pkt){console.log('connected');sock.send(new TextEncoder().encode('hello panel'));pkt=true}
  if(state.readable){console.log('echo:',new TextDecoder().decode(sock.recv()));break}
  if(count>5000)break;
 }
 if(log.includes('GUEST-END')&&/STATUS=\d+ GUEST-END/.test(log)&&log.includes('GUEST-END')) break;
 if(result==='Blocked')for(let {disk,block}of m.diskWanted()){
 let a=Buffer.alloc(chunk);const n=fs.readSync(disks[disk],a,0,chunk,block*chunk);m.diskFill(disk,block,a.subarray(0,n));
 }else if(result!=='Budget'){console.log(result,m.message,m.steps);break}
 if(Date.now()>last+10000){last=Date.now();console.log('STEPS',m.steps,'GUEST',Number(m.guestNs)/1e9,'MIPS',Number(m.steps)/1000/(last-t))}
 if(Date.now()-t>1500000)break;
}
