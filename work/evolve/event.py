from pathlib import Path
p=Path('app/metal-commands.mjs')
s=p.read_text().replace('let render,compute,active=0,scope=true;', 'let render,compute,wait,active=0,scope=true;').replace("""              check(!signals.size,'wait after an uncommitted signal');
              throw new MetalWait(event,value);""","""              wait=new MetalWait(event,value);
              if(!signals.size)throw wait;
              // The display can be waiting on an earlier signal in this
              // same command buffer. Submit that prefix, including all
              // dirty shared ranges, before parking at this wait.
              wait.offset=v.byteOffset-bytes.byteOffset-8;
              break;""").replace('      this.log(\'WebGPU completed ','''      if(wait){
        wait.signals=signals;
        throw wait;
      }
      this.log('WebGPU completed ''')
p.write_text(s)
p=Path('app/virtual-metal.mjs')
s=p.read_text().replace('batch.push({body,seq,id:wide(v,24)});','batch.push({body,seq,id:wide(v,24),cursor:40});')
i=s.index('      const start=Math.floor(performance.now()*1e6);',s.index('  async run(q)'))
j=s.index('    }\n    if(this.wakes!==before)',i)
s=s[:i]+'''      item.start??=Math.floor(performance.now()*1e6);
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
      if(item.wait?.signals){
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
'''+s[j:]
s=s.replace('const words=new BigUint64Array([BigInt(produced),BigInt(seq)]);','const words=new BigUint64Array([BigInt(produced),seq===null?state.getBigUint64(8,true):BigInt(seq)]);')
p.write_text(s)
p=Path('virtual-metal/probe.m')
s=p.read_text().replace('trial+3','trial+4').replace('trial+2','trial+3')
s=s.replace('      [cb encodeWaitForEvent:peer value:trial+3];','''      if(!trial)[cb encodeSignalEvent:event value:2];
      [cb encodeWaitForEvent:peer value:trial+3];''')
s=s.replace('      if(!trial)event.signaledValue=2;', '''      if(!trial){
        if(![peer waitUntilSignaledValue:2 timeoutMS:5000])return 45;
        event.signaledValue=3;
        puts("Metal: signal before wait verified");
      }''')
p.write_text(s)
