from pathlib import Path
p=Path('app/virtual-metal.mjs')
s=p.read_text().replace('import {MetalCommands}', 'import {MetalCommands,MetalWait}')
s=s.replace('export class VirtualMetal', '''const sharedNames=1<<26;
function eventPacket(seq,id,value){
  const bytes=new Uint8Array(32),v=view(bytes);
  put(v,0,1025);put(v,4,32);
  word(v,8,seq);word(v,16,id);word(v,24,value);
  return bytes;
}

export class VirtualMetal''')
s=s.replace('    this.clients=new Map();','''    this.clients=new Map();
    this.ports=new Map();
    this.nextPort=0;
    this.displayWaits=new Map();''')
s=s.replace('word(v,16,0);word(v,24,0);','word(v,16,sharedNames);word(v,24,sharedNames);')
s=s.replace('  async packet(link,slot,bytes){','''  // Hold the reply while the display waits. The relay can then forward the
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
  async packet(link,slot,bytes){''')
s=s.replace('this.connections.delete(slot);','this.connections.delete(slot);this.displayWaits.delete(slot);')
s=s.replace('client.record=this.record;', 'client.device=this;client.record=this.record;')
s=s.replace('      if(op!==4||!c)', '''      if(op>=5&&op<=10){
        const out=await this.port(slot,c,op,v,nin,nout);
        if(op===10)await this.resume(link);
        return out;
      }
      if(op!==4||!c)''')
s=s.replace('return await c.method(slot,selector,input,nout,wide(v,40),bytes.subarray(requestSize));','''const out=await c.method(slot,selector,input,nout,wide(v,40),bytes.subarray(requestSize));
      if(selector===0||selector===0x105&&bytes.length>=180&&get(v,176)===538)await this.resume(link);
      return out;''')
s=s.replace('    this.waiting=new Set();','''    this.waiting=new Set();
    this.listeners=new Map();
    this.pendingBytes=0;''')
s=s.replace('return ok(0,1<<14,1);','return ok(sharedNames,(1<<14)|(1<<6),1);')
s=s.replace('outSize:f});','outSize:f,pending:[]});')
s=s.replace('case 0x104:this.queues.delete(a);return ok();','''case 0x104:{
        const queue=this.queues.get(a);
        if(!queue)return reply(invalid);
        for(const [id,q] of this.listeners)if(q===queue)this.listeners.delete(id);
        for(const item of queue.pending)this.pendingBytes-=item.body.length;
        this.queues.delete(a);return ok();
      }''')
s=s.replace('      const id=wide(v,24);','''      if(this.pendingBytes+body.length>32<<20||q.pending.length>=256)throw Error('pending queue limit');
      q.pending.push({body,seq,id:wide(v,24)});
      this.pendingBytes+=body.length;
    }
    await this.write(q.submit+64,new Uint8Array(new BigUint64Array([BigInt(at)]).buffer));
    await this.run(q);
  }
  async run(q){
    while(q.pending.length){
      const item=q.pending[0],{body,seq,id}=item;
      if(item.wait&&item.wait.event.value<item.wait.value)break;''')
s=s.replace("      catch(e){status=5;this.log('Rejected Metal buffer ('+e.message+')');}", """      catch(e){
        if(e instanceof MetalWait){item.wait=e;break;}
        status=5;this.log('Rejected Metal buffer ('+e.message+')');
      }
      q.pending.shift();this.pendingBytes-=body.length;""")
s=s.replace('''        const event=new Uint8Array(32),v=view(event);
        put(v,0,1025);put(v,4,32);word(v,8,seq);word(v,16,id);word(v,24,value);
        notifications.push(event);''','''        notifications.push(eventPacket(seq,id,value));
        await this.device.changed(this.commands.objects.get(id),this,id);''')
s=s.replace('''    await this.write(q.submit+64,new Uint8Array(new BigUint64Array([BigInt(at)]).buffer));
    for(const slot''','''    await this.wake();
  }
  async wake(){
    for(const slot''')
s=s.replace('    while(q.pending.length){','    const before=this.wakes;\n    while(q.pending.length){').replace('    await this.wake();\n  }','    if(this.wakes!==before)await this.wake();\n  }')
p.write_text(s)
p=Path('app/metal-commands.mjs')
s=p.read_text().replace('export class MetalCommands',"""export class MetalWait extends Error{
  constructor(event,value){
    super('wait on a future Metal event');
    this.event=event;this.value=value;
  }
}

export class MetalCommands""")
s=s.replace('if(object){object.handle?.destroy();','if(object){this.memory.listeners?.delete(id);object.handle?.destroy();')
s=s.replace('if(value>event.value)event.value=value;', '''if(value>event.value){
        event.value=value;
        await this.memory.device?.changed(event,this.memory,id);
      }''')
s=s.replace("if(op===6)check(current>=value,'wait on a future Metal event');","""if(op===6){
            if(current<value){
              check(!signals.size,'wait after an uncommitted signal');
              throw new MetalWait(event,value);
            }
          }""")
p.write_text(s)
p=Path('app/metal-pipeline.mjs')
s=p.read_text().replace("n<=16<<20&&start+n<=total,'library span'","start+n<=total,'library span '+start+'+'+n+'/'+total")
p.write_text(s)
p=Path('app/guest-metal.mjs')
s=p.read_text().replace("op===1||op===4","op===1||op===4||op===7").replace("this.controller.packet(this,slot,op===4?null:data).then(r=>{","""const task=op===7?this.controller.poll(this):this.controller.packet(this,slot,op===4?null:data);
        task.then(r=>{""").replace("if(!r)this.head.set([4,0,0,0]);","""const tick=this.controller.displayWaits.size?1:0;
          if(!r)this.head.set([4,0,0,tick]);""").replace("else this.post(1,r.bytes,r.region||0);","else this.post(1,r.bytes,r.region||0,tick);")
p.write_text(s)
p=Path('virtual-metal/link.c')
s=p.read_text().replace('static int disk,','static int tick,disk,').replace('u32 op=n>0?1:4;', 'u32 op=n==-2?7:n>0?1:4;').replace('    if(op==1){','    if(op==1||op==4)tick=at;\n    if(op==1){').replace('    if(call(73,(long)sockets,Fds,0,0,0,0)<0)continue;', '''    // A display wait can expire even if no more GPU requests arrive.
    long timeout[2]={0,10000000};
    long count=call(73,(long)sockets,Fds,tick?(long)timeout:0,0,0,0);
    if(count<0)continue;
    if(!count){forward(1,-2);continue;}''')
p.write_text(s)
p=Path('app/metal-tests.mjs')
p.write_text(p.read_text().replace('assert.equal(u32(view(info),176+16),0);','assert.equal(u32(view(info),176+16),1<<26);'))
p=Path('app/check-guest-metal.mjs')
p.write_text(p.read_text().replace("'Metal: framebuffer fetch verified','std_vert1_lph + luma_boost_lph','Metal: framebuffer fetch verified'","'Metal: framebuffer fetch verified'"))
