// IGLK (Carryseed kernel/gpu_link.h), reims-graphics wire v3.
// One WebGPU device with separate, bounded object tables per GPU client.
import {MetalCommands,MetalWait} from './metal-commands.mjs';
export const transferLimit=4<<20;
const region=256<<20, page=16384, requestSize=176, replySize=176;
const invalid=0xe00002c2, unsupported=0xe00002c7;
const view=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);
const get=(v,p)=>v.getUint32(p,true), put=(v,p,x)=>v.setUint32(p,x,true);
const word=(v,p,x)=>v.setBigUint64(p,BigInt(x),true);
function wide(v,p){
  const n=Number(v.getBigUint64(p,true));
  if(!Number.isSafeInteger(n))throw Error('Metal integer overflow');
  return n;
}
function reply(status=0,values=[],payload=new Uint8Array(0),client=0,key=0n){
  const bytes=new Uint8Array(replySize+payload.length),v=view(bytes);
  put(v,0,status);put(v,4,values.length);put(v,8,payload.length);
  word(v,16,client);word(v,24,key);
  values.forEach((value,i)=>word(v,48+8*i,value));
  bytes.set(payload,replySize);
  return {bytes};
}

const sharedNames=1<<26;
// RgfxUserClientABI selector 5, without queue publication. Only the
// unacknowledged lifecycle messages of the negotiated feature set. Managed
// buffers, managed texture writes and escaped buffers are not advertised.
const batchSizes=new Map([[513,24],[518,56],[519,104],[535,72]]);
function batchMessages(bytes,client){
  if(!bytes.length||bytes.length>4096||bytes.length%8)return;
  const v=view(bytes),messages=[];
  for(let offset=0;offset<bytes.length;){
    if(offset+24>bytes.length)return;
    const type=get(v,offset),size=get(v,offset+4);
    if(batchSizes.get(type)!==size||offset+size>bytes.length)return;
    const own=pos=>v.getBigUint64(offset+pos,true)>>40n===BigInt(client);
    if(!own(16)||((type===518||type===535)&&!own(24))||
       (type===519&&v.getBigUint64(offset+40,true)!==0n&&!own(40)))return;
    messages.push(bytes.subarray(offset,offset+size));
    offset+=size;
  }
  return messages;
}
function eventPacket(seq,id,value){
  const bytes=new Uint8Array(32),v=view(bytes);
  put(v,0,1025);put(v,4,32);
  word(v,8,seq);word(v,16,id);word(v,24,value);
  return bytes;
}

export class VirtualMetal{
  constructor(gpu,record,log,compiler){
    this.compiler=compiler;
    this.gpu=gpu;this.log=log;
    this.connections=new Map();
    this.clients=new Map();
    this.ports=new Map();
    this.nextPort=0;
    this.displayWaits=new Map();
    this.record=Uint8Array.from(record);
    const v=view(this.record);
    if(get(v,0)!==0x56444749||get(v,4)!==3||get(v,36)+get(v,40)+48!==record.length)
      throw Error('Unsupported device descriptor');
    if(get(v,36)<1432)throw Error('Short capability record');
    const name=new TextEncoder().encode('Tabphone WebGPU');
    put(v,52,name.length);put(v,56,0);
    this.record.fill(0,1160,1480);this.record.set(name,1160);
    word(v,8,region);
    // Only the baseline wire protocol. Do not opt into native pages,
    // deferred pipelines, video queues or display ownership.
    word(v,16,sharedNames);word(v,24,sharedNames);put(v,32,0);
  }
  // Hold the reply while the display waits. The relay can then forward the
  // command that signals it, even when both arrive on the same virtual CPU.
  async poll(link){
    for(const [slot,{event,value,until}] of this.displayWaits){
      const ready=event.value>=value;
      if(!ready&&performance.now()<until)continue;
      this.displayWaits.delete(slot);
      await link.wake(slot,reply(ready?0:0xe00002d6,[event.value]).bytes);
    }
  }
  async port(slot,c,op,v,nin,nout){
    if(op===5){
      if(nin||this.ports.size>=4096)return reply(invalid);
      this.ports.set(++this.nextPort,null);
      return reply(0,[this.nextPort]);
    }
    const name=wide(v,48),event=this.ports.get(name);
    if(event===undefined)return reply(invalid);
    if(op===8){
      if(nin!==1)return reply(invalid);
      this.ports.delete(name);return reply();
    }
    if(op===6||op===7){
      if(!c?.open||nin!==4||nout!==(op===6?1:2)||wide(v,56)!==c.id)return reply(invalid);
      const id=wide(v,64),q=c.queues.get(wide(v,72)),objects=c.commands.objects;
      if(!q||Math.floor(id/2**40)!==c.id)return reply(invalid);
      if(op===6){
        const source=objects.get(id);
        if(event||!source?.shared||source.kind!=='event')return reply(invalid);
        this.ports.set(name,source);
        c.listeners.set(id,q);
        return reply(0,[0]);
      }
      if(!event||objects.has(id)||objects.size>=2048)return reply(invalid);
      objects.set(id,event);
      c.listeners.set(id,q);
      return reply(0,[0,event.value]);
    }
    if(!event||nin!==(op===9?3:2))return reply(invalid);
    const value=v.getBigUint64(56,true);
    if(op===9){
      if(event.value>=value)return reply(0,[event.value]);
      const ms=wide(v,64);
      if(!ms)return reply(0xe00002d6,[event.value]);
      this.displayWaits.set(slot,{event,value,until:performance.now()+ms});
      return null;
    }
    if(value>event.value){
      event.value=value;
      await this.changed(event);
    }
    return reply();
  }
  async changed(event,origin,id){
    if(!event.shared)return;
    for(const c of this.clients.values()){
      for(const [alias,q] of c.listeners){
        if(c===origin&&alias===id||c.commands.objects.get(alias)!==event)continue;
        // A listen queue has no submitted command buffers of its own.
        await c.complete(q,[eventPacket(0,alias,event.value)],0);
        await c.wake();
      }
    }
  }
  async resume(link){
    // A resumed queue may itself release a wait in another client.
    let progress;
    do{
      progress=false;
      for(const c of this.clients.values())for(const q of c.queues.values()){
        const wait=q.pending[0]?.wait;
        if(!wait||wait.event.value<wait.value)continue;
        await c.run(q);progress=true;
      }
    }while(progress);
    await this.poll(link);
  }
  async packet(link,slot,bytes){
    const c=this.connections.get(slot);
    if(!bytes){
      this.connections.delete(slot);this.displayWaits.delete(slot);
      if(c){
        c.waiting.delete(slot);
        if(![...this.connections.values()].includes(c)){
          c.commands.close();this.clients.delete(c.id);
          await link.close(c.id);
        }
      }
      return null;
    }
    if(bytes.length<requestSize)return reply(invalid);
    const v=view(bytes),op=get(v,4),selector=get(v,24),nin=get(v,28),nout=get(v,32);
    if(get(v,0)!==0x4b4c4749||nin>16||nout>16||get(v,36)>65536||
      get(v,36)+requestSize!==bytes.length)return reply(invalid);
    const key=v.getBigUint64(16,true);
    try{
      if(this.displayWaits.size)await this.poll(link);
      if(op===1)return reply(0,[],this.record);
      if(op===2&&!c){
        let id=1;while(this.clients.has(id))id++;
        if(id>16)return reply(unsupported);
        const token=crypto.getRandomValues(new BigUint64Array(1))[0];
        const client=new Client(id,token,this.gpu,link,this.log,this.compiler);
        client.device=this;client.record=this.record;this.connections.set(slot,client);this.clients.set(id,client);
        return {...reply(0,[],undefined,id,token),region:id};
      }
      if(op===3&&!c){
        const owner=this.clients.get(wide(v,8));
        if(!owner||key!==owner.key)return reply(invalid);
        this.connections.set(slot,owner);
        return reply();
      }
      if(op>=5&&op<=10){
        const out=await this.port(slot,c,op,v,nin,nout);
        if(op===10)await this.resume(link);
        return out;
      }
      if(op===11&&this.display){
        // The display connection uses plain_call without a client token.
        if(c||nin!==3||nout||get(v,36)||get(v,52))return reply(invalid);
        const surface=get(v,48);
        if(!this.display.present(surface)){
          if(surface&&!this.missed){this.missed=true;this.log('Panel scanout for IOSurface '+surface);}
          return reply(unsupported);
        }
        if(this.display.sequence===1)this.log('Metal display copied IOSurface '+surface);
        return reply(0,[1]);
      }
      if(op!==4||!c)return reply(unsupported);
      const input=Array.from({length:nin},(_,i)=>wide(v,48+8*i));
      const out=await c.method(slot,selector,input,nout,wide(v,40),bytes.subarray(requestSize));
      if(selector===0||selector===0x105&&bytes.length>=180&&get(v,176)===538)await this.resume(link);
      return out;
    }catch(error){
      this.log('Rejected GPU call '+selector.toString(16)+' ('+error.message+')');
      return reply(invalid);
    }
  }
}

class Client{
  constructor(id,key,gpu,link,log,compiler){
    Object.assign(this,{id,key,link,log});
    this.highWater=4<<20;
    this.nextResource=1;
    this.blocks=new Map();
    this.queues=new Map();
    this.waiting=new Set();
    this.listeners=new Map();
    this.pendingBytes=0;
    this.serial=this.wakes=0;
    this.commands=new MetalCommands(gpu,this,log,compiler);
  }
  validate(at,n){
    if(n>0&&at+n<=region)for(const [start,len] of this.blocks)
      if(at>=start&&at+n<=start+len)return;
    throw Error('unmapped region');
  }
  async read(at,n,target){
    this.validate(at,n);
    if(n>32<<20)throw Error('oversize read');
    if(n<=transferLimit)return this.link.read(this.id,at,n,target);
    const result=target??new Uint8Array(n);
    for(let i=0;i<n;i+=transferLimit){
      const part=result.subarray(i,i+transferLimit);
      const data=await this.link.read(this.id,at+i,part.length,part);
      if(data!==part)part.set(data);
    }
    return result;
  }
  // One transaction for a draw's disjoint constants and geometry. Check
  // every grant before posting; never broaden a read to cover a gap.
  // consume must copy synchronously (GPUQueue.writeBuffer does). The
  // command ring and other reads keep their own non-reusable storage.
  async readBatch(spans,consume){
    for(const [at,n] of spans){
      this.validate(at,n);
      if(n>32<<20)throw Error('oversize read');
    }
    for(let i=0;i<spans.length;){
      let end=i+1,total=spans[i][1];
      while(this.link.gather&&end<spans.length&&end-i<62&&total+spans[end][1]<=transferLimit)
        total+=spans[end++][1];
      // One bounded staging allocation per virtual device. Take it off
      // the free list across awaits. Clear reused bytes before a new grant
      // so even an incomplete relay packet cannot expose a previous client.
      let scratch;
      if(total>=65536){
        scratch=this.device.uploadScratch;
        this.device.uploadScratch=undefined;
        if(!scratch||scratch.length<total)scratch=new Uint8Array(2**Math.ceil(Math.log2(total)));
        else{
          scratch.fill(0,0,total);
          if(this.device.profile)this.device.profile.reusedBytes+=total;
        }
      }
      try{
        const target=scratch?.subarray(0,total);
        if(end===i+1){
          consume(i,await this.read(...spans[i],target));
          i++;continue;
        }
        const data=await this.link.gather(this.id,spans.slice(i,end),target);
        for(let pos=0;i<end;i++){
          const n=spans[i][1];
          consume(i,data.subarray(pos,pos+n));pos+=n;
        }
      }finally{
        if(scratch&&(!this.device.uploadScratch||this.device.uploadScratch.length<scratch.length))
          this.device.uploadScratch=scratch;
      }
    }
  }
  async write(at,bytes){
    this.validate(at,bytes.length);
    for(let i=0;i<bytes.length;i+=transferLimit)
      await this.link.write(this.id,at+i,bytes.subarray(i,i+transferLimit));
  }
  async method(slot,sel,input,nout,cap,body){
    const [a,b,d,e,f]=input;
    const ok=(...out)=>out.length===nout?reply(0,out):reply(invalid);
    if(sel===3&&a===undefined)return ok(sharedNames,(1<<14)|(1<<6)|(this.device.submitBatch?2:0),1);
    if(sel===0x10b&&[get(view(this.record),36),this.record.length-48].includes(cap))
      return reply(0,[],this.record.subarray(48,48+cap));
    if(sel===0x100&&nout===5){
      this.open=true;
      return ok(this.id,this.id*2**40,2**46+(this.id-1)*2**41,0,region);
    }
    if(!this.open)return reply(unsupported);
    switch(sel){
      case 5:{
        if(!this.device.submitBatch)return reply(unsupported);
        if(input.length||nout!==1||cap)return reply(invalid);
        const messages=batchMessages(body,this.id);
        if(!messages)return reply(invalid);
        // Validate the entire envelope before releasing even one object.
        // The guest may retry an unposted suffix. Never replay a prefix
        // that already changed a resource's lifetime.
        let posted=0;
        for(const message of messages){
          try{await this.commands.control(message,this.serial+1,0);}
          catch(error){
            this.log('Rejected GPU call 5 ('+error.message+')');
            return posted?ok(posted):reply(invalid);
          }
          this.serial++;
          posted++;
        }
        const p=this.device.profile;
        if(p){
          p.batches=(p.batches||0)+1;
          p.batchedOps=(p.batchedOps||0)+posted;
        }
        return ok(posted);
      }
      case 0x101:{
        const align=Math.max(page,b),size=Math.ceil(a/page)*page;
        if(!size||size>region||align>region||(align&(align-1))||nout!==1)return reply(invalid);
        // Keep the address of every live mapping stable. Reuse holes only
        // after the owner has returned them and scrub stale shared pages.
        const aligned=x=>Math.ceil(x/align)*align;
        let at=aligned(4<<20);
        for(const [base,len] of [...this.blocks].sort((a,b)=>a[0]-b[0])){
          if(at+size<=base)break;
          if(at<base+len)at=aligned(base+len);
        }
        if(at+size>region)return reply(invalid);
        if(at<this.highWater)await this.link.zero(this.id,at,Math.min(size,this.highWater-at));
        this.blocks.set(at,size);this.highWater=Math.max(this.highWater,at+size);
        const r=ok(at);word(view(r.bytes),32,at);word(view(r.bytes),40,size);
        return r;
      }
      case 0x102:
        if(nout||!this.blocks.delete(a))return reply(invalid);
        return ok();
      case 0x106:{
        const rid=this.nextResource;
        if(rid+64>16384)return reply(unsupported);
        this.nextResource+=64;
        return nout===2?ok(rid,64):ok(rid);
      }
      case 0x103:{
        if(nout!==1||input.length!==6||(b<d+256+f&&d<b+256+e)||Math.floor(a/2**40)!==this.id||!e||!f||(e&(e-1))||(f&(f-1))||
          e>16<<20||f>16<<20||e<256||f<256||this.queues.has(a))return reply(invalid);
        this.validate(b,256+e);this.validate(d,256+f);
        this.queues.set(a,{id:a,submit:b,complete:d,inSize:e,outSize:f,pending:[]});
        await this.write(b+128,new Uint8Array([1,0,0,0]));
        this.log('Metal queue opened');
        return ok(0);
      }
      case 0x104:{
        const queue=this.queues.get(a);
        if(!queue)return reply(invalid);
        for(const [id,q] of this.listeners)if(q===queue)this.listeners.delete(id);
        for(const item of queue.pending)this.pendingBytes-=item.body.length;
        this.queues.delete(a);return ok();
      }
      case 0x105:{
        if(body.length<24||body.length%8||nout!==1||cap>65536)return reply(invalid);
        const p=this.device.profile;
        if(p){
          const type=get(view(body),0);
          const ops=p.lifecycle??={};
          ops[type]=(ops[type]||0)+1;
        }
        const seq=++this.serial;
        const event=await this.commands.control(body,seq,cap);
        return reply(0,[seq],event?.subarray(0,cap));
      }
      case 0x107:
        if(a!==this.wakes)return ok(this.wakes);
        this.waiting.add(slot);return null;
      case 0:{
        const q=[...this.queues.values()].find(q=>q.submit===a);
        if(!q)return reply(invalid);
        await this.drain(q);
        return ok();
      }
      default:return reply(unsupported);
    }
  }
  async drain(q){
    const ring=view(await this.read(q.submit,72)),end=wide(ring,0);
    const batch=[];
    let at=wide(ring,64),size=0;
    if(end<at||end-at>q.inSize)throw Error('bad producer');
    let chunk,base;
    while(at<end){
      const offset=at%q.inSize,remain=q.inSize-offset;
      if(remain<16){
        if(remain>end-at)throw Error('short submit padding');
        at+=remain;continue;
      }
      // The producer has published these bytes. Snapshot each contiguous
      // part once, including headers. A wrapped ring needs at most two reads.
      if(!chunk||offset===0){
        base=offset;
        chunk=await this.read(q.submit+256+offset,Math.min(end-at,remain));
      }
      const pos=offset-base;
      const h=view(chunk.subarray(pos,pos+16)),tag=get(h,0),length=get(h,4);
      if(length<16||length%8||length>remain||length>end-at)throw Error('bad submit ring');
      at+=length;
      // RGFX_MSG_PAD writes only type and size. The next eight bytes
      // can contain arbitrary data from the previous lap of this ring.
      if(tag===0)continue;
      const seq=wide(h,8);
      let body=chunk.subarray(pos,pos+length);
      if(tag===769&&length===32){
        const ref=view(body);
        body=await this.read(wide(ref,16),wide(ref,24));
      }
      const v=view(body);
      if(get(v,0)!==768||get(v,4)!==body.length||body.length<40||wide(v,16)!==q.id||
        wide(v,32)!==body.length-40)throw Error('bad command buffer');
      size+=body.length;
      if(this.pendingBytes+size>32<<20||q.pending.length+batch.length>=256)throw Error('pending queue limit');
      if(body.buffer===chunk.buffer&&body.length!==chunk.length)body=body.slice();
      batch.push({body,seq,id:wide(v,24),cursor:40});
    }
    await this.write(q.submit+64,new Uint8Array(new BigUint64Array([BigInt(at)]).buffer));
    q.pending.push(...batch);
    this.pendingBytes+=size;
    await this.run(q);
  }
  async run(q){
    const before=this.wakes;
    while(q.pending.length){
      const item=q.pending[0],{body,seq,id}=item;
      if(item.wait&&item.wait.event.value<item.wait.value)break;
      item.wait=null;
      item.start??=Math.floor(performance.now()*1e6);
      let status=0,signals=[];
      const notifications=[];
      try{signals=await this.commands.execute(body.subarray(item.cursor));}
      catch(e){
        if(e instanceof MetalWait){
          item.wait=e;
          if(!e.signals)break;
          signals=e.signals;
          item.cursor+=e.offset;
        }else{
          status=5;this.log('Rejected Metal buffer ('+e.message+')');
        }
      }
      if(!item.scheduled){
        const scheduled=new Uint8Array(24),v=view(scheduled);
        put(v,0,1029);put(v,4,24);word(v,8,seq);word(v,16,id);
        notifications.push(scheduled);item.scheduled=true;
      }
      for(const [alias,value] of signals){
        notifications.push(eventPacket(seq,alias,value));
        await this.device.changed(this.commands.objects.get(alias),this,alias);
      }
      // A prefix releases its events but must not advance the completed
      // sequence or release guest resources retained for the suffix.
      if(item.wait){
        item.wait.signals=null;
        await this.complete(q,notifications,null);
        break;
      }
      q.pending.shift();this.pendingBytes-=body.length;
      const done=new Uint8Array(48),out=view(done);
      put(out,0,1024);put(out,4,48);word(out,8,seq);word(out,16,id);
      word(out,24,item.start);word(out,32,Math.floor(performance.now()*1e6));put(out,40,status);
      notifications.push(done);
      await this.complete(q,notifications,seq);
    }
    if(this.wakes!==before)await this.wake();
  }
  async wake(){
    for(const slot of this.waiting)await this.link.wake(slot,reply(0,[this.wakes]).bytes);
    this.waiting.clear();
  }
  async complete(q,events,seq){
    const state=view(await this.read(q.complete,72));
    let produced=wide(state,0);
    const consumed=wide(state,64);
    // Retire adjacent records together. Never publish the producer
    // counter until the records on both sides of a wrap are visible.
    let offset=produced%q.outSize,used=0;
    const records=new Uint8Array(events.reduce((n,event)=>n+event.length,0));
    for(const event of events){
      const tail=q.outSize-produced%q.outSize;
      const pad=tail<event.length?tail:0;
      if(consumed>produced||produced-consumed+pad+event.length>q.outSize)throw Error('completion ring full');
      if(pad||produced%q.outSize===0&&used){
        if(used)await this.write(q.complete+256+offset,records.subarray(0,used));
        // RgfxReplyReader reads type + size even when just eight bytes
        // remain. Unwritten bytes can stall the guest at the end of a lap.
        if(pad){
          const marker=new Uint8Array(8);put(view(marker),4,pad);
          await this.write(q.complete+256+produced%q.outSize,marker);
          if(this.device?.profile){
            const p=this.device.profile;
            p.completionWraps=(p.completionWraps||0)+1;
            if(pad===8)p.shortPads=(p.shortPads||0)+1;
          }
        }
        offset=used=0;
      }
      produced+=pad;
      records.set(event,used);used+=event.length;
      produced+=event.length;
    }
    if(used)await this.write(q.complete+256+offset,records.subarray(0,used));
    const words=new BigUint64Array([BigInt(produced),seq===null?state.getBigUint64(8,true):BigInt(seq)]);
    await this.write(q.complete,new Uint8Array(words.buffer));
    this.wakes++;
  }
}
