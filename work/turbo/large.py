p='virtual-metal/link.c'
s=open(p).read().replace("Limit=1024*1024","Limit=4*1024*1024")
open(p,'w').write(s)
p='app/virtual-metal.mjs'
s=open(p).read().replace("const region=256","export const transferLimit=4<<20;\nconst region=256")
s=s.replace("""    if(n<=1<<20)return this.link.read(this.id,at,n);
    const result=new Uint8Array(n);
    for(let i=0;i<n;i+=1<<20)result.set(await this.link.read(this.id,at+i,Math.min(n-i,1<<20)),i);""","""    if(n<=transferLimit)return this.link.read(this.id,at,n);
    const result=new Uint8Array(n);
    for(let i=0;i<n;i+=transferLimit){
      const part=result.subarray(i,i+transferLimit);
      const data=await this.link.read(this.id,at+i,part.length,part);
      if(data!==part)part.set(data);
    }""").replace('<=1<<20','<=transferLimit').replace('i+=1<<20','i+=transferLimit').replace('i+(1<<20)','i+transferLimit')
open(p,'w').write(s)
p='app/guest-metal.mjs'
s=open(p).read().replace('import {VirtualMetal}', 'import {VirtualMetal,transferLimit as limit}').replace('and 1 MiB','and 4 MiB').replace('page=4096,limit=1<<20','page=4096')
s=s.replace('this.payload=new Uint8Array(limit);','''// Incoming socket packets have a separate small staging area. Large
    // transfers go straight into the requested view, up to 4 MiB at a time.
    this.payload=new Uint8Array(65536+176);''')
s=s.replace('      const data=n<=inline?bytes.slice(16,16+n):this.payload.slice(0,n);','''      const data=n<=inline?bytes.slice(16,16+n):this.answer?.target??this.payload.slice(0,n);
      this.source=null;''')
s=s.replace("if(this.active||!(op===1", "if(this.active||n>this.payload.length||!(op===1")
s=s.replace('''    if(write)this.payload.set(bytes,p);
    else bytes.set(this.payload.subarray(p,p+bytes.length));''','''    // Direct I/O rounds the last transfer up to a page. Consume or
    // zero only its padding. Never touch bytes after a caller's view.
    if(write){
      const dst=this.answer?.target??this.payload;
      if(p<dst.length)dst.set(bytes.subarray(0,dst.length-p),p);
    }else{
      const data=this.source?.subarray(p,p+bytes.length);
      if(data)bytes.set(data);
      bytes.fill(0,data?.length??0);
    }''')
s=s.replace('post(code,data,id,at=0){','post(code,data,id,at=0,target){').replace("""    if(typeof data!=='number')(n<=inline?this.small:this.payload).set(data);
    this.head.set([code,n,id,at]);
    if(code!==1)return new Promise(resolve=>{this.answer={code,size:code===2?n:code===9?at:0,resolve};});""","""    const size=code===2?n:code===9?at:0;
    if(target&&target.length!==size)throw Error('Metal destination size');
    if(size>inline)target??=new Uint8Array(size);
    if(typeof data!=='number'){
      if(n<=inline)this.small.set(data);
      else this.source=data;
    }
    this.head.set([code,n,id,at]);
    if(code!==1)return new Promise(resolve=>{this.answer={code,size,resolve,target};});""").replace('read(id,at,n){return this.post(2,n,id,at);}', 'read(id,at,n,target){return this.post(2,n,id,at,target);}')
open(p,'w').write(s)
p='app/metal-tests.mjs'
s=open(p).read().replace("import {VirtualMetal}","import {VirtualMetal,transferLimit}").replace('4096+(1<<20)-1','4096+transferLimit-1').replace('import {colorTarget}', 'import {colorTarget,compile}')
open(p,'w').write(s)
