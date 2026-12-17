from pathlib import Path
p=Path('app/guest-metal.mjs')
s=Path('pulse/orig/guest-metal.mjs').read_text()
s=s.replace("      const data=n<=inline?", """      if(this.controller.profile)this.controller.profile.receivedBytes+=n;
      const data=n<=inline?""")
s=s.replace("    const size=code===2?", """    if(this.controller.profile&&typeof data!=='number')this.controller.profile.sentBytes+=n;
    const size=code===2?""")
s=s.replace('  gather(id,spans){','  gather(id,spans,target){').replace('spans.flat()).buffer),id,total);','spans.flat()).buffer),id,total,target);')
p.write_text(s)
p=Path('app/virtual-metal.mjs')
s=Path('pulse/orig/virtual-metal.mjs').read_text()
s=s.replace('  async read(at,n){','  async read(at,n,target){').replace('return this.link.read(this.id,at,n);\n    const result=new Uint8Array(n);','return this.link.read(this.id,at,n,target);\n    const result=target??new Uint8Array(n);')
s=s.replace('  async readBatch(spans,consume){','''  // consume must copy synchronously (GPUQueue.writeBuffer does). The
  // command ring and other reads keep their own non-reusable storage.
  async readBatch(spans,consume){''')
i=s.index('      if(end===i+1){')
j=s.index('\n    }\n  }\n  async write',i)
s=s[:i]+'''      // One bounded staging allocation per virtual device. Take it off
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
      }'''+s[j:]
p.write_text(s)
p=Path('app/worker.mjs')
s=p.read_text().replace('profile={runMs:0,','profile={receivedBytes:0,sentBytes:0,reusedBytes:0,runMs:0,')
p.write_text(s)
p=Path('app/metal-commands.mjs')
s=p.read_text().replace('if(spans.length>1&&this.memory.readBatch)','if(spans.length&&this.memory.readBatch)')
p.write_text(s)
p=Path('app/metal-tests.mjs')
s=p.read_text()
i=s.index("test('AIR reuse distinguishes")
s=s[:i]+'''test('Large WebGPU uploads reuse bounded staging and keep queued reads independent',async()=>{
  const {send,device,link,call,at}=simulator();
  await send(request(2));await call(0x100,[],5);await call(0x101,[2*transferLimit,16384],1);
  const c=device.clients.get(1),size=transferLimit+9;
  const seen=[];
  let pattern=13;
  link.read=(id,start,n,target)=>{
    assert.equal(id,1);
    if(!target)return new Uint8Array(n).fill(91);
    assert.equal(target.length,n);
    assert.ok(target.every(v=>v===0));
    seen.push(target.buffer);
    return target.fill(pattern++);
  };
  const upload=()=>c.readBatch([[at,size]],(i,data)=>{
    assert.equal(i,0);assert.equal(data.length,size);
    assert.equal(data[0],pattern-2);assert.equal(data[size-1],pattern-1);
  });
  await upload();
  const retained=await c.read(at,65536);
  await upload();
  assert.equal(seen.length,4);assert.ok(seen.every(b=>b===seen[0]));
  assert.equal(retained[0],91);assert.notEqual(retained.buffer,seen[0]);
  link.gather=(id,spans,target)=>{
    assert.equal(target.buffer,seen[0]);assert.equal(target.length,65536);
    assert.ok(target.every(v=>v===0));return target.fill(71,32768);
  };
  await c.readBatch([[at,32768],[at+65536,32768]],(i,data)=>{
    assert.equal(data.length,32768);assert.equal(data[0],i*71);
  });
  await assert.rejects(c.readBatch([[at,65536]],()=>{throw Error('upload cancelled');}),/cancelled/);
  assert.equal(device.uploadScratch.buffer,seen[0]);
});

'''+s[i:]
p.write_text(s)
