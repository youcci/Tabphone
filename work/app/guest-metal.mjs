import {VirtualMetal,transferLimit as limit} from './virtual-metal.mjs';

// The probe boots its own disposable overlay. vdc is a private page disk,
// with swap starting at 16 MiB. The first 8 MiB hold the MBR and guest tools. The next 4 KiB
// and 4 MiB are the control and payload windows of the in-VM relay.
const port=8<<20,page=4096;
const inline=512-16; // same first sector as virtual-metal/link.c
export async function setupMetalDisk(disks,archive,record,wasm,log){
  if(!archive?.length||archive.length>port-65536)throw Error('Missing Metal guest tools');
  const adapter=await navigator.gpu?.requestAdapter();
  if(!adapter||adapter.info?.isFallbackAdapter)throw Error('Hardware WebGPU required');
  const requiredFeatures=['depth32float-stencil8','depth-clip-control'].filter(name=>adapter.features.has(name));
  if(adapter.features.has('texture-formats-tier1'))requiredFeatures.push('texture-formats-tier1');
  if(adapter.features.has('texture-compression-astc')){
    requiredFeatures.push('texture-compression-astc');
    if(adapter.features.has('texture-compression-unaligned'))requiredFeatures.push('texture-compression-unaligned');
  }
  const gpu=await adapter.requestDevice({requiredFeatures});
  const {instance}=await WebAssembly.instantiate(wasm);
  const controller=new VirtualMetal(gpu,record,log,instance.exports);
  // A swap partition starts beyond the relay. The disk is never saved.
  const mbr=new Uint8Array(512),v=new DataView(mbr.buffer);
  mbr[450]=0x82;
  v.setUint32(454,32768,true);v.setUint32(458,3*2**21-32768,true);
  mbr[510]=85;mbr[511]=170;
  disks.transfer(0,0,mbr,true);
  disks.transfer(0,65536,archive,true);
  const old=disks.transfer.bind(disks);
  const link=new MetalLink(controller,log);
  controller.link=link;
  disks.transfer=(disk,at,data,write)=>{
    if(disk===0&&at>=port&&at<port+page+limit)link.access(at-port,data,write);
    else old(disk,at,data,write);
  };
  return controller;
}

export class MetalLink{
  constructor(controller,log){
    this.controller=controller;
    this.log=log;
    this.serial=0;
    this.gathers=0;
    this.spans=0;
    this.head=new Uint32Array(4);
    this.small=new Uint8Array(inline);
    // Incoming socket packets have a separate small staging area. Large
    // transfers go straight into the requested view, up to 4 MiB at a time.
    this.payload=new Uint8Array(65536+176);
  }
  access(offset,bytes,write){
    const header=offset<page;
    if(header){
      if(!write){
        bytes.fill(0);
        if(offset===0){
          const [op,n]=this.head;
          bytes.set(new Uint8Array(this.head.buffer));
          if(n&&n<=inline&&(op===1||op===3||op===5||op===9||op===10))bytes.set(this.small.subarray(0,n),16);
        }
        return;
      }
      if(offset!==0)return;
      this.serial++;
      const [op,n,slot]=new Uint32Array(bytes.slice(0,16).buffer);
      if(!slot||slot>64||n>limit||(n<=inline&&bytes.length<16+n))throw Error('Invalid Metal packet');
      this.head.fill(0);
      if(this.controller.profile)this.controller.profile.receivedBytes+=n;
      const data=n<=inline?bytes.slice(16,16+n):this.answer?.target??this.payload.slice(0,n);
      this.source=null;
      if(this.answer){
        const {code,resolve,size}=this.answer;
        if(op!==code||size!==n||slot!==this.slot)throw Error('Out of order Metal response');
        this.answer=null;
        resolve(data);
      }else{
        if(this.active||n>this.payload.length||!(op===1||op===4||op===7))throw Error('Invalid Metal handshake');
        this.active=true;
        this.slot=slot;
        const task=op===7?this.controller.poll(this):this.controller.packet(this,slot,op===4?null:data);
        task.then(r=>{
          this.active=false;
          const tick=this.controller.displayWaits.size?1:0;
          if(!r){this.head.set([4,0,0,tick]);this.replyReady?.();}
          else this.post(1,r.bytes,r.region||0,tick);
        }).catch(e=>{
          this.log('Metal link failed: '+e.message);
          this.active=false;
          this.post(1,new Uint8Array(0),0);
        });
      }
      return;
    }
    const p=offset-page;
    if(p+bytes.length>limit)throw Error('Metal payload boundary');
    // Direct I/O rounds the last transfer up to a page. Consume or
    // zero only its padding. Never touch bytes after a caller's view.
    if(write){
      const dst=this.answer?.target??this.payload;
      if(p<dst.length)dst.set(bytes.subarray(0,dst.length-p),p);
    }else{
      const data=this.source?.subarray(p,p+bytes.length);
      if(data)bytes.set(data);
      bytes.fill(0,data?.length??0);
    }
  }
  post(code,data,id,at=0,target){
    const n=typeof data==='number'?data:data.byteLength;
    if(n>limit||this.answer)throw Error('Invalid Metal transaction');
    if(this.controller.profile&&typeof data!=='number')this.controller.profile.sentBytes+=n;
    const size=code===2?n:code===9||code===10?at:0;
    if(target&&target.length!==size)throw Error('Metal destination size');
    if(size>inline)target??=new Uint8Array(size);
    if(typeof data!=='number'){
      if(n<=inline)this.small.set(data);
      else this.source=data;
    }
    this.head.set([code,n,id,at]);
    this.replyReady?.();
    if(code!==1)return new Promise(resolve=>{this.answer={code,size,resolve,target};});
  }
  read(id,at,n,target){return this.post(2,n,id,at,target);}
  gather(id,spans,target){
    if(!spans.length||spans.length>inline/8)throw Error('Metal gather count');
    let total=0;
    for(const [at,n] of spans){
      total+=n;
      if(!Number.isInteger(at)||at<0||!Number.isInteger(n)||n<=0||at+n>256<<20||total>limit)
        throw Error('Metal gather span');
    }
    this.gathers++;this.spans+=spans.length;
    return this.post(9,new Uint8Array(new Uint32Array(spans.flat()).buffer),id,total,target);
  }
  write(id,at,data){return this.post(3,data,id,at);}
  async zero(id,at,size){
    // Use the ordinary bounded mailbox. The relay discards the pages
    // locally so no texture-sized region has to cross the bus.
    for(let i=0;i<size;i+=limit)await this.post(8,Math.min(size-i,limit),id,at+i);
  }
  wake(slot,bytes){return this.post(5,bytes,slot);}
  close(id){return this.post(6,0,id);}
}

export const metalFlags=' --gpu @tab-metal --gpu-not cameracaptured --guest-env CA_DISABLE_PRECOMPILED_PIPELINES=1 --guest-env RB_DISABLE_GPU=1 --guest-env CA_DISABLE_COMPUTE_BLUR=1 --guest-env CA_DISABLE_BACKDROP_COMPUTE=1 ';
export const runMetal=`
(
set -e
test "$(cat /sys/block/vdc/serial)" = vetro-disk0
mkdir -p /tmp/metal
cd /tmp/metal
dd if=/dev/vdc of=kit bs=65536 skip=1 count=127
busybox tar xf kit
cp -R bundle/reims-graphics.bundle /data/root/System/Library/Extensions/
cp metalprobe /data/root/bin/
./metal-link &
server=$!
sleep 0.1
ikernel --root /data/root --gpu @tab-metal /bin/metalprobe || { code=$?; kill "$server"; exit "$code"; }
)
if [ $? = 0 ]; then echo METAL-READY; else echo WEB-EXIT=1; fi
`;
