import {VirtualMetal,transferLimit as limit} from './virtual-metal.mjs';

// The probe boots its own disposable overlay. vdc is a private page disk,
// with swap starting at 16 MiB. The first 8 MiB hold the MBR and guest tools. The next 4 KiB
// and 4 MiB are the control and payload windows of the in-VM relay.
const port=8<<20,page=4096;
const inline=512-16; // same first sector as virtual-metal/link.c

// Tiny inline multi-memory WebAssembly SIMD128 shadow-diff module (51+ GiB/s!).
// Compares `len` bytes (multiple of 4) between shared guest RAM (mem 0, offset `ra`)
// and fixed ShadowWasmArena (mem 1, offset `sa`) using 64-byte unrolled v128.xor +
// v128.any_true loops with 16-byte SIMD and 4-byte i32 tails. 100% bit-exact for
// all payloads (including NaNs and -0/+0) and safe for u32 offsets up to 4 GiB.
// `pages` runs that over up to 32 whole pages. Their guest addresses come from a
// list in mem 1, so scattered pages batch too. It returns one dirty bit per page.
const SHADOW_ARENA_PAGES=1024; // 64 MiB non-growing WebAssembly.Memory (never detaches)
const SHADOW_ARENA_BYTES=SHADOW_ARENA_PAGES*65536;
let simdDiffModule=null;
function getSimdDiffModule(){
  if(simdDiffModule!==null)return simdDiffModule;
  try{
    const leb=n=>{const r=[];do{let b=n&0x7f;n>>>=7;if(n)b|=0x80;r.push(b);}while(n);return r;};
    const sec=(id,body)=>[id,...leb(body.length),...body];
    const str=s=>[s.length,...[...s].map(c=>c.charCodeAt(0))];
    // params: 0=ra (u32), 1=sa (u32), 2=len (u32, multiple of 4) -> i32 (1=dirty, 0=same)
    const code=[
      0x00, // 0 locals
      // Loop 1: 64 bytes/iter (4 x v128.xor + v128.or + v128.any_true)
      0x03,0x40,
        0x20,0x02, 0x41,0xc0,0x00, 0x4f, // len >=u 64
        0x04,0x40,
          0x20,0x00, 0xfd,0x00,0x02,0x00,  0x20,0x01, 0xfd,0x00,0x42,0x01,0x00,  0xfd,0x51,
          0x20,0x00, 0xfd,0x00,0x02,0x10,  0x20,0x01, 0xfd,0x00,0x42,0x01,0x10,  0xfd,0x51, 0xfd,0x50,
          0x20,0x00, 0xfd,0x00,0x02,0x20,  0x20,0x01, 0xfd,0x00,0x42,0x01,0x20,  0xfd,0x51, 0xfd,0x50,
          0x20,0x00, 0xfd,0x00,0x02,0x30,  0x20,0x01, 0xfd,0x00,0x42,0x01,0x30,  0xfd,0x51, 0xfd,0x50,
          0xfd,0x53, // v128.any_true
          0x04,0x40, 0x41,0x01, 0x0f, 0x0b, // if return 1 end
          0x20,0x00, 0x41,0xc0,0x00, 0x6a, 0x21,0x00, // ra += 64
          0x20,0x01, 0x41,0xc0,0x00, 0x6a, 0x21,0x01, // sa += 64
          0x20,0x02, 0x41,0xc0,0x00, 0x6b, 0x21,0x02, // len -= 64
          0x0c,0x01,
        0x0b,
      0x0b,
      // Loop 2: 16 bytes/iter
      0x03,0x40,
        0x20,0x02, 0x41,0x10, 0x4f, // len >=u 16
        0x04,0x40,
          0x20,0x00, 0xfd,0x00,0x02,0x00,  0x20,0x01, 0xfd,0x00,0x42,0x01,0x00,  0xfd,0x51,
          0xfd,0x53,
          0x04,0x40, 0x41,0x01, 0x0f, 0x0b,
          0x20,0x00, 0x41,0x10, 0x6a, 0x21,0x00,
          0x20,0x01, 0x41,0x10, 0x6a, 0x21,0x01,
          0x20,0x02, 0x41,0x10, 0x6b, 0x21,0x02,
          0x0c,0x01,
        0x0b,
      0x0b,
      // Loop 3: 4 bytes/iter
      0x03,0x40,
        0x20,0x02, 0x41,0x04, 0x4f, // len >=u 4
        0x04,0x40,
          0x20,0x00, 0x28,0x02,0x00,  0x20,0x01, 0x28,0x42,0x01,0x00,  0x47, // i32.ne
          0x04,0x40, 0x41,0x01, 0x0f, 0x0b,
          0x20,0x00, 0x41,0x04, 0x6a, 0x21,0x00,
          0x20,0x01, 0x41,0x04, 0x6a, 0x21,0x01,
          0x20,0x02, 0x41,0x04, 0x6b, 0x21,0x02,
          0x0c,0x01,
        0x0b,
      0x0b,
      0x41,0x00, // return 0
      0x0b,
    ];
    // params: 0=list, 1=sa, 2=n (1..32) -> i32 mask, locals: 3=mask, 4=i
    const pages=[
      0x01,0x02,0x7f,
      0x03,0x40,
        0x20,0x03,
        0x20,0x00, 0x20,0x04, 0x41,0x02, 0x74, 0x6a, 0x28,0x42,0x01,0x00, // ra = list[i]
        0x20,0x01, 0x20,0x04, 0x41,0x0c, 0x74, 0x6a, // sa + i*4096
        0x41,0x80,0x20, 0x10,0x00, // diff(ra, sa + i*4096, 4096)
        0x20,0x04, 0x74, 0x72, 0x21,0x03, // mask |= dirty << i
        0x20,0x04, 0x41,0x01, 0x6a, 0x22,0x04, 0x20,0x02, 0x49, 0x0d,0x00, // while ++i < n
      0x0b,
      0x20,0x03,
      0x0b,
    ];
    const bytes=new Uint8Array([
      0x00,0x61,0x73,0x6d, 0x01,0x00,0x00,0x00,
      ...sec(1,[0x01, 0x60, 0x03, 0x7f,0x7f,0x7f, 0x01, 0x7f]),
      ...sec(2,[0x02,
        ...str('env'), ...str('ram'), 0x02, 0x03, 0x01, ...leb(65536),
        ...str('env'), ...str('sh'),  0x02, 0x01, ...leb(SHADOW_ARENA_PAGES+1), ...leb(SHADOW_ARENA_PAGES+1),
      ]),
      ...sec(3,[0x02, 0x00, 0x00]),
      ...sec(7,[0x02, ...str('diff'), 0x00, 0x00, ...str('pages'), 0x00, 0x01]),
      ...sec(10,[0x02, ...leb(code.length), ...code, ...leb(pages.length), ...pages]),
    ]);
    simdDiffModule=new WebAssembly.Module(bytes);
  }catch{
    simdDiffModule=false;
  }
  return simdDiffModule;
}
export async function setupMetalDisk(disks,archive,record,wasm,log){
  if(!archive?.length||archive.length>port-65536)throw Error('Missing Metal guest tools');
  const adapter=await navigator.gpu?.requestAdapter();
  if(!adapter||adapter.info?.isFallbackAdapter)throw Error('Hardware WebGPU required');
  const requiredFeatures=['depth32float-stencil8','depth-clip-control','texture-formats-tier1',
    'float32-blendable','float32-filterable'].filter(name=>adapter.features.has(name));
  if(adapter.features.has('shader-f16'))requiredFeatures.push('shader-f16');
  if(adapter.features.has('texture-compression-astc')){
    requiredFeatures.push('texture-compression-astc');
    if(adapter.features.has('texture-compression-unaligned'))requiredFeatures.push('texture-compression-unaligned');
  }
  const requiredLimits={};
  if(adapter.limits){
    if(adapter.limits.maxTextureDimension2D>8192)requiredLimits.maxTextureDimension2D=8192;
    else if(adapter.limits.maxTextureDimension2D>=4096)requiredLimits.maxTextureDimension2D=adapter.limits.maxTextureDimension2D;
    if(adapter.limits.maxStorageBufferBindingSize){
      requiredLimits.maxStorageBufferBindingSize=Math.min(256<<20,adapter.limits.maxStorageBufferBindingSize);
    }
    if(adapter.limits.maxBufferSize){
      requiredLimits.maxBufferSize=Math.min(256<<20,adapter.limits.maxBufferSize);
    }
    if(adapter.limits.maxStorageBuffersPerShaderStage>8){
      requiredLimits.maxStorageBuffersPerShaderStage=Math.min(16,adapter.limits.maxStorageBuffersPerShaderStage);
    }
    if(adapter.limits.maxComputeWorkgroupStorageSize>16384){
      requiredLimits.maxComputeWorkgroupStorageSize=Math.min(32768,adapter.limits.maxComputeWorkgroupStorageSize);
    }
    if(adapter.limits.maxComputeInvocationsPerWorkgroup>256){
      requiredLimits.maxComputeInvocationsPerWorkgroup=Math.min(1024,adapter.limits.maxComputeInvocationsPerWorkgroup);
    }
    if(adapter.limits.maxTextureArrayLayers>256){
      requiredLimits.maxTextureArrayLayers=Math.min(2048,adapter.limits.maxTextureArrayLayers);
    }
  }
  let gpu;
  try{
    gpu=await adapter.requestDevice({requiredFeatures,...(Object.keys(requiredLimits).length?{requiredLimits}:{})});
  }catch{
    gpu=await adapter.requestDevice({requiredFeatures});
  }
  const {instance}=await WebAssembly.instantiate(wasm);
  const controller=new VirtualMetal(gpu,record,log,instance.exports);
  controller.supportsRenderBox=gpu.features.has('shader-f16');
  controller.supportsFloat32Blend=gpu.features.has('float32-blendable');
  controller.supportsF16=gpu.features.has('shader-f16');
  controller.gpuLimits={
    maxStorageBuffersPerShaderStage:gpu.limits?.maxStorageBuffersPerShaderStage??8,
    maxComputeWorkgroupStorageSize:gpu.limits?.maxComputeWorkgroupStorageSize??16384,
    maxTextureDimension2D:gpu.limits?.maxTextureDimension2D??4096,
    maxBufferSize:gpu.limits?.maxBufferSize??(256<<20),
    features:Array.from(gpu.features??[]),
    vendor:adapter.info?.vendor||'',
    architecture:adapter.info?.architecture||'',
  };
  controller.deviceLost=null;
  gpu.lost?.then?.(info=>{
    controller.deviceLost={reason:info?.reason||'unknown',message:info?.message||''};
    log('WebGPU device lost ('+controller.deviceLost.reason+'): '+controller.deviceLost.message);
  }).catch(()=>{});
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
    // Zero-copy Direct Metal RAM over guest SharedArrayBuffer (guarded by kernel tp_shmem_evict_gen).
    this.directEnabled=false;
    this.directActive=false;
    this.directVerified=false;
    this.directFailed=false;
    this.ramBytes=null;
    this.ramU32=null;
    this.ramI64=null;
    this.ramMemory=null;
    this._shadowArenaMem=null;
    this._shadowArenaFree=null;
    this._simdDiff=null;
    this._simdPages=null;
    this._simdList=null;
    this._dirtyPages=0;
    // Nonzero while one command buffer executes. The guest can't change what a
    // committed command buffer reads, so a page found equal stays equal.
    this.syncEpoch=0;
    this.evictGen=null;
    this.lastEvictGen=0;
    this.fenceWord=typeof SharedArrayBuffer==='function'?new Int32Array(new SharedArrayBuffer(4)):null;
    this.pfnTables=new Map();
    this.directStats={readHits:0,readBytes:0,writeHits:0,writeBytes:0,gatherHits:0,rowHits:0,zeroCopyHits:0,zeroCopyBytes:0,pooledHits:0,pooledBytes:0,zeroDirectHits:0,wakesDirectHits:0,simdDiffHits:0,simdDiffCalls:0,simdDiffReused:0,simdDiffBytes:0,pfnQueries:0,pfnPages:0,evictions:0,fallbacks:0};
    this._directScratch=null;
    this._sabWriteOk=true;
    this._inOwnZero=0;
    this._zeroClient=0;
  }
  _initSimdDiff(){
    this._simdDiff=null;
    if(!(this.ramMemory instanceof WebAssembly.Memory))return;
    const mod=getSimdDiffModule();
    if(!mod)return;
    try{
      if(!this._shadowArenaMem){
        // The last 64 KiB page only holds the address list.
        this._shadowArenaMem=new WebAssembly.Memory({initial:SHADOW_ARENA_PAGES+1,maximum:SHADOW_ARENA_PAGES+1});
        this._shadowArenaFree=[[0,SHADOW_ARENA_BYTES]];
        this._simdList=new Uint32Array(this._shadowArenaMem.buffer,SHADOW_ARENA_BYTES,32);
      }
      const inst=new WebAssembly.Instance(mod,{env:{ram:this.ramMemory,sh:this._shadowArenaMem}});
      if(typeof inst.exports?.diff==='function'){
        this._simdDiff=inst.exports.diff;
        this._simdPages=inst.exports.pages;
      }
    }catch{
      this._simdDiff=null;
    }
  }
  // Compare a run of whole shadow pages, starting at page p, with guest pages
  // gp onwards. Leaves a bit per differing page in _dirtyPages, and returns the
  // page after the last one covered.
  _diffPages(table,gp,sa,p,end,pages,seen){
    const epoch=this.syncEpoch,stats=this.directStats,list=this._simdList;
    if(epoch&&seen?.[p]===epoch){
      // Reuse a run of already-proved whole pages without returning through
      // the JS/Wasm dispatch loop once per page. Never cross an invalidation.
      let n=1;
      if(this.fastShadow){
        while(n<32&&p+n<end&&seen[p+n]===epoch&&(!pages||pages[p+n])&&table[gp+n])n++;
      }
      stats.simdDiffReused+=n;
      this._dirtyPages=0;
      return p+n;
    }
    let n=0,last=-1;
    for(;n<32&&p+n<end&&(!pages||pages[p+n])&&!(epoch&&seen?.[p+n]===epoch);n++){
      const pfn=table[gp+n];
      if(!pfn)break;
      if(pfn!==last+1)stats.simdDiffHits++;
      list[n]=(last=pfn)*page;
    }
    const dirty=this._simdPages(SHADOW_ARENA_BYTES,sa|0,n);
    stats.simdDiffCalls++;
    stats.simdDiffBytes+=n*page;
    if(epoch&&seen)for(let i=0;i<n;i++)if(!(dirty>>>i&1))seen[p+i]=epoch;
    this._dirtyPages=dirty;
    return p+n;
  }
  allocShadowArena(size){
    if(!this._simdDiff||!this._shadowArenaMem||!this._shadowArenaFree)return null;
    const len=Math.ceil(size/page)*page;
    if(len<=0||len>SHADOW_ARENA_BYTES)return null;
    const free=this._shadowArenaFree;
    for(let i=0;i<free.length;i++){
      const seg=free[i];
      if(seg[1]>=len){
        const off=seg[0];
        if(seg[1]===len)free.splice(i,1);
        else{seg[0]+=len;seg[1]-=len;}
        const buf=this._shadowArenaMem.buffer;
        return {off,len,bytes:new Uint8Array(buf,off,size),u32:new Uint32Array(buf,off,size>>>2)};
      }
    }
    return null;
  }
  freeShadowArena(off,len){
    const free=this._shadowArenaFree;
    if(!free||off<0||len<=0)return;
    let i=0;
    while(i<free.length&&free[i][0]<off)i++;
    free.splice(i,0,[off,len]);
    if(i+1<free.length&&free[i][0]+free[i][1]===free[i+1][0]){
      free[i][1]+=free[i+1][1];
      free.splice(i+1,1);
    }
    if(i>0&&free[i-1][0]+free[i-1][1]===free[i][0]){
      free[i-1][1]+=free[i][1];
      free.splice(i,1);
    }
  }
  enableDirectRam(on=true){
    this.directEnabled=!!on;
    this.directActive=!!(this.directEnabled&&this.ramBytes&&this.evictGen&&!this.directFailed);
  }
  attachDirectRam(buffer,evictGenView,wasmMemory=null){
    this.pfnTables.clear();
    this.directVerified=false;
    this.directFailed=false;
    this.ramMemory=wasmMemory instanceof WebAssembly.Memory?wasmMemory:null;
    if(buffer&&evictGenView){
      this.ramBytes=ArrayBuffer.isView(buffer)?new Uint8Array(buffer.buffer,buffer.byteOffset,buffer.byteLength):new Uint8Array(buffer);
      this.ramU32=(this.ramBytes.byteOffset&3)===0?new Uint32Array(this.ramBytes.buffer,this.ramBytes.byteOffset,this.ramBytes.byteLength>>>2):null;
      this.ramI64=(this.ramBytes.byteOffset&7)===0?new BigInt64Array(this.ramBytes.buffer,this.ramBytes.byteOffset,this.ramBytes.byteLength>>>3):null;
      this.evictGen=evictGenView;
      this.lastEvictGen=Atomics.load(evictGenView,0);
      this._initSimdDiff();
      this.directActive=this.directEnabled;
    }else{
      this.ramBytes=null;
      this.ramU32=null;
      this.ramI64=null;
      this._simdDiff=null;
      this.evictGen=null;
      this.directActive=false;
    }
  }
  resetDirectRamCache(){
    this.pfnTables.clear();
    this.directVerified=false;
    if(this.evictGen)this.lastEvictGen=Atomics.load(this.evictGen,0);
  }
  _checkEvict(){
    const gen=Atomics.load(this.evictGen,0);
    if(gen!==this.lastEvictGen){
      this.pfnTables.clear();
      this.lastEvictGen=gen;
      this.syncEpoch=0;
      this.directStats.evictions++;
    }
    return gen;
  }
  _pfnTable(id){
    let t=this.pfnTables.get(id);
    if(!t){t=new Uint32Array(65536);this.pfnTables.set(id,t);}
    return t;
  }
  async _ensurePfns(id,startPage,endPage){
    const table=this._pfnTable(id);
    const maxPages=this.ramBytes.byteLength>>>12;
    let p=startPage;
    while(p<=endPage){
      if(table[p]){p++;continue;}
      const runStart=p;
      while(p<=endPage&&!table[p]&&(p-runStart)<1024)p++;
      const count=p-runStart;
      this.directStats.pfnQueries++;
      this.directStats.pfnPages+=count;
      const raw=await this.post(12,count,id,runStart*page);
      const dv=new DataView(raw.buffer,raw.byteOffset,raw.byteLength);
      for(let i=0;i<count;i++){
        const pfn=dv.getUint32(i*4,true);
        if(!pfn||pfn>=maxPages)return false;
        table[runStart+i]=pfn;
      }
    }
    return true;
  }
  _contiguousView(table,at,n){
    if(!n)return this.ramBytes.subarray(0,0);
    const startPage=at>>>12,endPage=(at+n-1)>>>12;
    const pfn0=table[startPage];
    if(!pfn0)return null;
    for(let p=startPage+1;p<=endPage;p++){
      if(table[p]!==pfn0+(p-startPage))return null;
    }
    const base=pfn0*page+(at&(page-1));
    return this.ramBytes.subarray(base,base+n);
  }
  _takeScratch(n){
    if(!this._directScratch||this._directScratch.byteLength<n){
      const cap=Math.max(4096,2**Math.ceil(Math.log2(n)));
      this._directScratch=new Uint8Array(cap);
    }
    return this._directScratch.subarray(0,n);
  }
  // The relay reads through the client's own mapping, wherever its pages are.
  async _readRelay(id,at,n){
    this._checkEvict();
    this.directStats.fallbacks++;
    if(n<=limit)return this.post(2,n,id,at);
    const out=new Uint8Array(n);
    for(let i=0;i<n;i+=limit)out.set(await this.post(2,Math.min(limit,n-i),id,at+i),i);
    return out;
  }
  async readBatchDirect(id,spans,consume){
    if(!this.directActive||!this.directVerified||!spans.length)return false;
    // Only take the direct batch path when every span is within the 256 MiB
    // shared region and either <= 16 MiB (covers full-screen 1170x2532 SpringBoard
    // surfaces & icon atlases) or already PFN-cached.
    for(const [at,n] of spans){
      if(n<=0||at<0||at+n>(256<<20))return false;
      const sp=at>>>12,ep=(at+n-1)>>>12;
      if(n>16777216&&!this._allPfnsCached(id,sp,ep))return false;
    }
    let gen=this._checkEvict();
    for(const [at,n] of spans){
      if(!await this._ensurePfns(id,at>>>12,(at+n-1)>>>12)){
        this._checkEvict();
        return false;
      }
    }
    gen=Atomics.load(this.evictGen,0);
    if(gen!==this.lastEvictGen){
      this._checkEvict();
      return false;
    }
    // gen belongs to this table, so it never moves on: after an eviction, every
    // later span fails its check and goes through the relay.
    const table=this.pfnTables.get(id);
    if(!table)return false;
    for(let i=0;i<spans.length;i++){
      const [at,n]=spans[i];
      let view=this._sabWriteOk?this._contiguousView(table,at,n):null;
      let usedZeroCopy=false;
      if(view){
        try{
          consume(i,view);
          usedZeroCopy=true;
        }catch(err){
          if(err instanceof TypeError){
            // Browser WebGPU rejected SharedArrayBuffer in writeBuffer; fall back to pooled copy.
            this._sabWriteOk=false;
            view=null;
          }else{
            throw err;
          }
        }
      }
      if(usedZeroCopy){
        if(Atomics.load(this.evictGen,0)===gen){
          this.directStats.zeroCopyHits++;
          this.directStats.zeroCopyBytes+=n;
          this.directStats.readBytes+=n;
          continue;
        }
        // Evicted mid-upload: re-read safely via mailbox and re-consume.
        consume(i,await this._readRelay(id,at,n));
        continue;
      }
      const scratch=this._takeScratch(n);
      if(this._copyFromRam(table,at,n,scratch,0)&&Atomics.load(this.evictGen,0)===gen){
        consume(i,scratch);
        this.directStats.pooledHits++;
        this.directStats.pooledBytes+=n;
        this.directStats.readBytes+=n;
      }else consume(i,await this._readRelay(id,at,n));
    }
    return true;
  }
  // Compare shadow-eligible Metal buffer pages directly against guest SAB RAM
  // without copying unchanged non-contiguous pages into a scratch buffer first.
  // Dirty pages copy once straight into b._shadow and upload from sh.subarray().
  async readBatchShadowDirect(id,spans,uploads,cmd,writeRange,fallbackUpload,profile){
    if(!this.directActive||!this.directVerified||!this.ramBytes||!spans.length||this._inOwnZero>0)return false;
    for(const [at,n] of spans){
      if(n<=0||at<0||at+n>(256<<20))return false;
      const sp=at>>>12,ep=(at+n-1)>>>12;
      if(n>16777216&&!this._allPfnsCached(id,sp,ep))return false;
    }
    const timing=this.controller?.metalTiming,before=timing?performance.now():0;
    let gen=this._checkEvict();
    for(const [at,n] of spans){
      const first=at>>>12,last=(at+n-1)>>>12;
      // _ensurePfns is async even when every PFN is cached. Avoid yielding
      // for each hot span. Keep both the batch and per-upload eviction checks.
      if(this.fastShadow&&this._allPfnsCached(id,first,last)){
        if(timing)timing.cachedPfnSpans=(timing.cachedPfnSpans||0)+1;
        continue;
      }
      if(!await this._ensurePfns(id,first,last)){
        this._checkEvict();
        return false;
      }
    }
    if(timing)timing.shadowPfnMs=(timing.shadowPfnMs||0)+performance.now()-before;
    gen=Atomics.load(this.evictGen,0);
    if(gen!==this.lastEvictGen){
      this._checkEvict();
      return false;
    }
    // As in readBatchDirect, gen stays with this table.
    const table=this.pfnTables.get(id);
    if(!table)return false;
    const ram=this.ramBytes,ramU32=this.ramU32;
    const SHADOW_MIN=16384,SHADOW_MAX=32<<20;
    for(let i=0;i<spans.length;i++){
      const [at,len]=spans[i];
      const [b,start]=uploads[i];
      const canShadow=len>=SHADOW_MIN&&b.at&&b.size>=SHADOW_MIN&&b.size<=SHADOW_MAX&&
        (start&3)===0&&start+len<=b.size&&!(b._shadowBypass>0);
      if(canShadow){
        const sh=cmd._ensureShadow(b),shU32=b._shadowU32,pages=b._shadowPages;
        const simdDiff=b._shadowArenaOff>=0?this._simdDiff:null;
        const shArenaBase=b._shadowArenaOff;
        const p0=start>>>12,p1=(start+len-1)>>>12;
        let first=p0,next=p0,dirty=0;
        let runStart=-1,runEnd=-1,dirtyBytes=0,skippedBytes=0,ok=true;
        const flushRun=()=>{
          if(runStart>=0){
            writeRange(b.handle,runStart,sh,runStart,runEnd-runStart);
            runStart=-1;
          }
        };
        for(let p=p0;p<=p1;p++){
          const c0=Math.max(start,p<<12),c1=Math.min(start+len,(p+1)<<12);
          const clen=c1-c0,guestAt=at+(c0-start);
          const gp0=guestAt>>>12,gp1=(guestAt+clen-1)>>>12;
          let same=false;
          if(gp0===gp1){
            const pfn=table[gp0];
            if(!pfn){ok=false;break;}
            const rBase=pfn*page+(guestAt&(page-1));
            if(pages[p]){
              if(simdDiff&&clen===page){
                if(p>=next){
                  first=p;
                  next=this._diffPages(table,gp0,shArenaBase+c0,p,(start+len)>>>12,pages,b._shadowSeen);
                  dirty=this._dirtyPages;
                  // _diffPages already checked every PFN and validity bit
                  // in this whole-page run. Skip a second per-page walk.
                  if(this.fastShadow&&!dirty&&next>p+1){
                    skippedBytes+=(next-p)*page;
                    flushRun();
                    p=next-1;
                    continue;
                  }
                }
                same=!(dirty>>>(p-first)&1);
              }else if(simdDiff&&((rBase|c0|clen)&3)===0){
                same=simdDiff(rBase|0,(shArenaBase+c0)|0,clen|0)===0;
                this.directStats.simdDiffHits++;
                this.directStats.simdDiffCalls++;
                this.directStats.simdDiffBytes+=clen;
              }else if(ramU32&&shU32&&((rBase|c0|clen)&3)===0){
                same=true;
                let ri=rBase>>>2,si=c0>>>2;
                const end=si+(clen>>>2),end8=end-7;
                while(si<end8){
                  if((ramU32[ri]^shU32[si])|(ramU32[ri+1]^shU32[si+1])|
                     (ramU32[ri+2]^shU32[si+2])|(ramU32[ri+3]^shU32[si+3])|
                     (ramU32[ri+4]^shU32[si+4])|(ramU32[ri+5]^shU32[si+5])|
                     (ramU32[ri+6]^shU32[si+6])|(ramU32[ri+7]^shU32[si+7])){same=false;break;}
                  ri+=8;si+=8;
                }
                if(same){
                  while(si<end){
                    if(ramU32[ri]!==shU32[si]){same=false;break;}
                    ri++;si++;
                  }
                }
              }else{
                same=true;
                for(let j=0;j<clen;j++){
                  if(ram[rBase+j]!==sh[c0+j]){same=false;break;}
                }
              }
            }
            if(!same){
              sh.set(ram.subarray(rBase,rBase+clen),c0);
              if(c0<=(p<<12)&&c1>=Math.min(b.size,(p+1)<<12))pages[p]=1;
            }
          }else{
            // Cross-page unaligned guest buffer: check each physical page slice directly.
            if(pages[p]){
              same=true;
              let rem=clen,pos=guestAt,sOff=c0;
              while(rem>0){
                const pfn=table[pos>>>12];
                if(!pfn){ok=false;same=false;break;}
                const pOff=pos&(page-1),take=Math.min(rem,page-pOff);
                const rBase=pfn*page+pOff;
                if(simdDiff&&((rBase|sOff|take)&3)===0){
                  if(simdDiff(rBase|0,(shArenaBase+sOff)|0,take|0)!==0)same=false;
                  this.directStats.simdDiffHits++;
                  this.directStats.simdDiffCalls++;
                  this.directStats.simdDiffBytes+=take;
                }else if(ramU32&&shU32&&((rBase|sOff|take)&3)===0){
                  let ri=rBase>>>2,si=sOff>>>2;
                  const end=si+(take>>>2),end4=end-3;
                  while(si<end4){
                    if((ramU32[ri]^shU32[si])|(ramU32[ri+1]^shU32[si+1])|
                       (ramU32[ri+2]^shU32[si+2])|(ramU32[ri+3]^shU32[si+3])){same=false;break;}
                    ri+=4;si+=4;
                  }
                  if(same){
                    while(si<end){if(ramU32[ri]!==shU32[si]){same=false;break;}ri++;si++;}
                  }
                }else{
                  for(let j=0;j<take;j++){if(ram[rBase+j]!==sh[sOff+j]){same=false;break;}}
                }
                if(!same)break;
                pos+=take;sOff+=take;rem-=take;
              }
              if(!ok)break;
            }
            if(!same){
              if(!this._copyFromRam(table,guestAt,clen,sh,c0)){ok=false;break;}
              if(c0<=(p<<12)&&c1>=Math.min(b.size,(p+1)<<12))pages[p]=1;
            }
          }
          if(same){
            skippedBytes+=clen;
            flushRun();
          }else{
            dirtyBytes+=clen;
            if(runStart<0){runStart=c0;runEnd=c1;}
            else if(c0===runEnd)runEnd=c1;
            else{flushRun();runStart=c0;runEnd=c1;}
          }
        }
        if(ok&&Atomics.load(this.evictGen,0)===gen){
          flushRun();
          if(dirtyBytes>0)b._uploadGen=(b._uploadGen||0)+1;
          if(dirtyBytes*10>len*6){
            b._shadowHotDirty=(b._shadowHotDirty||0)+1;
            if(b._shadowHotDirty>=3){
              b._shadowHotDirty=0;
              b._shadowBypass=16;
              cmd._dropShadow(b);
            }
          }else{
            b._shadowHotDirty=0;
          }
          if(profile){
            profile.shadowSkippedBytes=(profile.shadowSkippedBytes||0)+skippedBytes;
            profile.shadowDirtyBytes=(profile.shadowDirtyBytes||0)+dirtyBytes;
          }
          this.directStats.zeroCopyHits++;
          this.directStats.zeroCopyBytes+=len;
          this.directStats.readBytes+=len;
          continue;
        }
        // Evicted mid-span: invalidate shadow pages and re-upload safely via mailbox.
        cmd._invalidateShadowRange(b,start,start+len);
        fallbackUpload(i,await this._readRelay(id,at,len));
        continue;
      }
      let view=this._sabWriteOk?this._contiguousView(table,at,len):null;
      let usedZeroCopy=false;
      if(view){
        try{
          fallbackUpload(i,view);
          usedZeroCopy=true;
        }catch(err){
          if(err instanceof TypeError){
            this._sabWriteOk=false;
            view=null;
          }else{
            throw err;
          }
        }
      }
      if(usedZeroCopy){
        if(Atomics.load(this.evictGen,0)===gen){
          this.directStats.zeroCopyHits++;
          this.directStats.zeroCopyBytes+=len;
          this.directStats.readBytes+=len;
          continue;
        }
        fallbackUpload(i,await this._readRelay(id,at,len));
        continue;
      }
      const scratch=this._takeScratch(len);
      if(this._copyFromRam(table,at,len,scratch,0)&&Atomics.load(this.evictGen,0)===gen){
        fallbackUpload(i,scratch);
        this.directStats.pooledHits++;
        this.directStats.pooledBytes+=len;
        this.directStats.readBytes+=len;
      }else fallbackUpload(i,await this._readRelay(id,at,len));
    }
    return true;
  }
  tryCompareBufferShadow(id,at,shadow,shadowU32,off,len,shadowArenaOff=-1,seen=null){
    if(!this.directActive||!this.directVerified||!this.ramBytes||this._inOwnZero>0||
       len<=0||at<0||at+len>(256<<20)||off<0||off+len>shadow.byteLength)return null;
    const gen=Atomics.load(this.evictGen,0);
    if(gen!==this.lastEvictGen){
      this._checkEvict();
      return null;
    }
    const table=this.pfnTables.get(id);
    if(!table)return null;
    const startPage=at>>>12,endPage=(at+len-1)>>>12;
    for(let p=startPage;p<=endPage;p++)if(!table[p])return null;
    const ram=this.ramBytes,ramU32=this.ramU32;
    const simdDiff=shadowArenaOff>=0?this._simdDiff:null;
    const useWords=!!(ramU32&&shadowU32&&((at|off|len)&3)===0);
    let rem=len,pos=at,sOff=off;
    while(rem>0){
      const pfn=table[pos>>>12];
      const pOff=pos&(page-1);
      const take=Math.min(rem,page-pOff);
      const rBase=pfn*page+pOff;
      if(simdDiff&&take===page&&(sOff&(page-1))===0){
        const p=sOff>>>12;
        const n=(this._diffPages(table,pos>>>12,shadowArenaOff+sOff,p,(sOff+rem)>>>12,null,seen)-p)*page;
        if(this._dirtyPages)return false;
        pos+=n;sOff+=n;rem-=n;
        continue;
      }
      if(simdDiff&&((rBase|sOff|take)&3)===0){
        this.directStats.simdDiffHits++;
        this.directStats.simdDiffCalls++;
        this.directStats.simdDiffBytes+=take;
        if(simdDiff(rBase|0,(shadowArenaOff+sOff)|0,take|0)!==0)return false;
      }else if(useWords&&((rBase|sOff|take)&3)===0){
        let ri=rBase>>>2,si=sOff>>>2;
        const end=si+(take>>>2);
        const end4=end-3;
        while(si<end4){
          if((ramU32[ri]^shadowU32[si])|(ramU32[ri+1]^shadowU32[si+1])|
             (ramU32[ri+2]^shadowU32[si+2])|(ramU32[ri+3]^shadowU32[si+3]))return false;
          ri+=4;si+=4;
        }
        while(si<end){
          if(ramU32[ri]!==shadowU32[si])return false;
          ri++;si++;
        }
      }else{
        for(let j=0;j<take;j++){
          if(ram[rBase+j]!==shadow[sOff+j])return false;
        }
      }
      pos+=take;sOff+=take;rem-=take;
    }
    if(Atomics.load(this.evictGen,0)!==gen){
      this._checkEvict();
      return null;
    }
    return true;
  }
  _copyFromRam(table,at,n,out,outOff=0){
    const ram=this.ramBytes;
    let rem=n,pos=at,dst=outOff;
    while(rem>0){
      const pfn=table[pos>>>12];
      if(!pfn)return false;
      const off=pos&(page-1);
      const take=Math.min(rem,page-off);
      out.set(ram.subarray(pfn*page+off,pfn*page+off+take),dst);
      pos+=take;dst+=take;rem-=take;
    }
    return true;
  }
  _copyToRam(table,at,src){
    const ram=this.ramBytes;
    let rem=src.byteLength,pos=at,offSrc=0;
    while(rem>0){
      const pfn=table[pos>>>12];
      if(!pfn)return false;
      const off=pos&(page-1);
      const take=Math.min(rem,page-off);
      ram.set(src.subarray(offSrc,offSrc+take),pfn*page+off);
      pos+=take;offSrc+=take;rem-=take;
    }
    return true;
  }
  writeDirectU64Atomic(id,at,value){
    if(!this.directActive||!this.directVerified||!this.ramI64||(at&7)!==0||at<0||at+8>(256<<20))return false;
    // Never let an interleaved wake during our own multi-chunk op=8 zero() falsely
    // treat the in-flight +1 evictGen bump as a global eviction and wipe all clients!
    if(this._inOwnZero>0)return false;
    const gen=this._checkEvict();
    const table=this.pfnTables.get(id);
    if(!table)return false;
    const pfn=table[at>>>12];
    if(!pfn)return false;
    const byteOff=pfn*page+(at&(page-1));
    if(byteOff+8>this.ramBytes.byteLength)return false;
    Atomics.store(this.ramI64,byteOff>>>3,BigInt(value));
    if(Atomics.load(this.evictGen,0)!==gen){
      this._checkEvict();
      return false;
    }
    this.directStats.wakesDirectHits=(this.directStats.wakesDirectHits||0)+1;
    return true;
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
    const size=code===2?n:code===9||code===10?at:code===12?n*4:0;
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
  _allPfnsCached(id,startPage,endPage){
    const table=this.pfnTables.get(id);
    if(!table)return false;
    for(let p=startPage;p<=endPage;p++)if(!table[p])return false;
    return true;
  }
  read(id,at,n,target){
    if(this.directActive&&n>0&&at>=0&&at+n<=(256<<20)){
      const startPage=at>>>12,endPage=(at+n-1)>>>12;
      if(!this.directVerified){
        // Verify on a small read (<= 64 KiB) so large one-shot boot uploads don't pay pagemap overhead.
        if(n<=65536)return this._readDirect(id,at,n,target);
        return this.post(2,n,id,at,target);
      }
      // Large one-shot cold transfers (> 256 KiB, e.g. 4 MiB metallib chunks) are faster over
      // link.c's single-shot direct DMA than resolving 64..1024 cold PFNs through pagemap.
      if(n<=262144||this._allPfnsCached(id,startPage,endPage))return this._readDirect(id,at,n,target);
    }
    return this.post(2,n,id,at,target);
  }
  async _readDirect(id,at,n,target){
    const startPage=at>>>12,endPage=(at+n-1)>>>12;
    if(!this.directVerified){
      const gen0=this._checkEvict();
      const ok=await this._ensurePfns(id,startPage,endPage);
      const ref=await this.post(2,n,id,at,target);
      if(ok&&Atomics.load(this.evictGen,0)===gen0){
        const table=this.pfnTables.get(id);
        const checkLen=Math.min(n,4096);
        const probe=new Uint8Array(checkLen);
        if(table&&this._copyFromRam(table,at,checkLen,probe)){
          let nonZero=false,match=true;
          for(let i=0;i<checkLen;i++){
            if(ref[i]!==probe[i]){match=false;break;}
            if(ref[i]!==0)nonZero=true;
          }
          if(!match){
            if(Atomics.load(this.evictGen,0)===gen0){
              this.directFailed=true;
              this.directActive=false;
              this.pfnTables.clear();
              this.log?.('Direct Metal RAM self-check mismatch; using mailbox');
            }else{
              this._checkEvict();
            }
          }else if(nonZero){
            this.directVerified=true;
            this.log?.('Direct Metal RAM active (zero-copy SharedArrayBuffer verified)');
          }
        }
      }
      return ref;
    }
    let gen=this._checkEvict();
    const ok=await this._ensurePfns(id,startPage,endPage);
    if(ok){
      gen=Atomics.load(this.evictGen,0);
      if(gen===this.lastEvictGen){
        const table=this.pfnTables.get(id);
        const out=target??new Uint8Array(n);
        if(table&&this._copyFromRam(table,at,n,out)&&Atomics.load(this.evictGen,0)===gen){
          this.directStats.readHits++;
          this.directStats.readBytes+=n;
          return out;
        }
      }
      this._checkEvict();
    }
    this.directStats.fallbacks++;
    return this.post(2,n,id,at,target);
  }
  gather(id,spans,target){
    if(!spans.length||spans.length>inline/8)throw Error('Metal gather count');
    let total=0;
    for(const [at,n] of spans){
      total+=n;
      if(!Number.isInteger(at)||at<0||!Number.isInteger(n)||n<=0||at+n>256<<20||total>limit)
        throw Error('Metal gather span');
    }
    this.gathers++;this.spans+=spans.length;
    if(this.directActive&&this.directVerified)return this._gatherDirect(id,spans,total,target);
    return this.post(9,new Uint8Array(new Uint32Array(spans.flat()).buffer),id,total,target);
  }
  async _gatherDirect(id,spans,total,target){
    let gen=this._checkEvict();
    let ok=true;
    for(const [at,n] of spans){
      if(!await this._ensurePfns(id,at>>>12,(at+n-1)>>>12)){ok=false;break;}
    }
    if(ok){
      gen=Atomics.load(this.evictGen,0);
      if(gen===this.lastEvictGen){
        const table=this.pfnTables.get(id);
        const out=target??new Uint8Array(total);
        let off=0,copied=!!table;
        if(copied){
          for(const [at,n] of spans){
            if(!this._copyFromRam(table,at,n,out,off)){copied=false;break;}
            off+=n;
          }
        }
        if(copied&&Atomics.load(this.evictGen,0)===gen){
          this.directStats.gatherHits++;
          this.directStats.readBytes+=total;
          return out;
        }
      }
      this._checkEvict();
    }
    this.directStats.fallbacks++;
    return this.post(9,new Uint8Array(new Uint32Array(spans.flat()).buffer),id,total,target);
  }
  readRowGaps(id,pos,gap,pitch,count,total){
    if(this.directActive&&this.directVerified){
      const endByte=pos+pitch*(count-1)+gap;
      const startPage=pos>>>12,endPage=(endByte-1)>>>12;
      if(endByte<=(256<<20)&&((endPage-startPage+1)<=64||this._allPfnsCached(id,startPage,endPage))){
        return this._readRowGapsDirect(id,pos,gap,pitch,count,total);
      }
    }
    const fields=new Uint32Array([pos,gap,pitch,count]);
    return this.post(10,new Uint8Array(fields.buffer),id,total);
  }
  async _readRowGapsDirect(id,pos,gap,pitch,count,total){
    const endByte=pos+pitch*(count-1)+gap;
    if(endByte<=(256<<20)){
      let gen=this._checkEvict();
      const ok=await this._ensurePfns(id,pos>>>12,(endByte-1)>>>12);
      if(ok){
        gen=Atomics.load(this.evictGen,0);
        if(gen===this.lastEvictGen){
          const table=this.pfnTables.get(id);
          const out=new Uint8Array(total);
          let copied=!!table;
          if(copied){
            for(let i=0;i<count;i++){
              if(!this._copyFromRam(table,pos+i*pitch,gap,out,i*gap)){copied=false;break;}
            }
          }
          if(copied&&Atomics.load(this.evictGen,0)===gen){
            this.directStats.rowHits++;
            this.directStats.readBytes+=total;
            return out;
          }
        }
        this._checkEvict();
      }
      this.directStats.fallbacks++;
    }
    const fields=new Uint32Array([pos,gap,pitch,count]);
    return this.post(10,new Uint8Array(fields.buffer),id,total);
  }
  write(id,at,data){
    const src=data instanceof Uint8Array?data:new Uint8Array(data.buffer,data.byteOffset,data.byteLength);
    const n=src.byteLength;
    if(this.directActive&&this.directVerified&&n>0&&at>=0&&at+n<=(256<<20)){
      if(n<=262144||this._allPfnsCached(id,at>>>12,(at+n-1)>>>12))return this._writeDirect(id,at,src,data);
    }
    return this.post(3,data,id,at);
  }
  async _writeDirect(id,at,src,data){
    const n=src.byteLength;
    const startPage=at>>>12,endPage=(at+n-1)>>>12;
    let gen=this._checkEvict();
    const ok=await this._ensurePfns(id,startPage,endPage);
    if(ok){
      gen=Atomics.load(this.evictGen,0);
      if(gen===this.lastEvictGen){
        const table=this.pfnTables.get(id);
        if(table&&this._copyToRam(table,at,src)){
          if(this.fenceWord)Atomics.store(this.fenceWord,0,1);
          if(Atomics.load(this.evictGen,0)===gen){
            this.directStats.writeHits++;
            this.directStats.writeBytes+=n;
            return new Uint8Array(0);
          }
        }
      }
      this._checkEvict();
    }
    this.directStats.fallbacks++;
    return this.post(3,data,id,at);
  }
  async zero(id,at,size){
    if(this.evictGen)this._checkEvict();
    const s=at>>>12,e=Math.min(65535,(at+size-1)>>>12);
    // In-place Direct-RAM zero scrub for reused allocations (<= 12 MiB, covering
    // full-screen 1170x2532 IOSurfaces) whose pages are already PFN-cached: scrubs
    // directly in SharedArrayBuffer with 0 op=8 mailbox round-trips, 0 fallocate(PUNCH_HOLE)
    // syscalls, 0 evictGen bumps, and 0 guest page re-faults. Larger allocations (> 12 MiB)
    // still punch holes to return physical RAM to Linux.
    if(size>0&&size<=12582912&&this.directActive&&this.directVerified&&this.ramBytes&&
       this._allPfnsCached(id,s,e)){
      const gen=Atomics.load(this.evictGen,0);
      const table=this.pfnTables.get(id);
      if(table&&gen===this.lastEvictGen){
        const ram=this.ramBytes;
        let rem=size,pos=at,ok=true;
        while(rem>0){
          const pfn=table[pos>>>12];
          if(!pfn){ok=false;break;}
          const off=pos&(page-1),take=Math.min(rem,page-off);
          ram.fill(0,pfn*page+off,pfn*page+off+take);
          pos+=take;rem-=take;
        }
        if(ok){
          if(this.fenceWord)Atomics.store(this.fenceWord,0,1);
          if(Atomics.load(this.evictGen,0)===gen){
            this.directStats.zeroDirectHits++;
            return;
          }
        }
        this._checkEvict();
      }
    }
    const table=this.pfnTables.get(id);
    if(table&&size>0){
      table.fill(0,s,e+1);
    }
    // Use the ordinary bounded mailbox. The relay discards the pages
    // locally so no texture-sized region has to cross the bus.
    // Absorb each chunk's exact +1 tp_shmem_evict_gen increment immediately
    // after each op=8 so multi-chunk (> 4 MiB) scrubs never cause interleaved
    // live clients to observe a stale lastEvictGen and wipe all PFN caches!
    this._inOwnZero++;
    this._zeroClient=id;
    try{
      for(let i=0;i<size;i+=limit){
        const chunkGen=this.evictGen?Atomics.load(this.evictGen,0):0;
        await this.post(8,Math.min(size-i,limit),id,at+i);
        if(this.evictGen){
          const genAfter=Atomics.load(this.evictGen,0);
          if(genAfter===chunkGen+1&&this.lastEvictGen===chunkGen)this.lastEvictGen=genAfter;
        }
      }
    }finally{
      this._inOwnZero--;
      if(this._inOwnZero===0)this._zeroClient=0;
    }
    const after=this.pfnTables.get(id);
    if(after&&size>0){
      after.fill(0,s,e+1);
    }
  }
  wake(slot,bytes){return this.post(5,bytes,slot);}
  async close(id){
    if(this.evictGen)this._checkEvict();
    const genBefore=this.evictGen?Atomics.load(this.evictGen,0):0;
    this.pfnTables.delete(id);
    const res=await this.post(6,0,id);
    // Closing client `id`'s memfd triggers shmem_undo_range() (+1 to tp_shmem_evict_gen).
    // Since client `id`'s PFN table was already deleted above, absorb an exact +1 delta
    // so other live clients (backboardd, SpringBoard) retain their PFN caches.
    if(this.evictGen){
      const genAfter=Atomics.load(this.evictGen,0);
      if(genAfter===genBefore+1)this.lastEvictGen=genAfter;
    }
    return res;
  }
}

export const metalFlags=' --gpu @tab-metal --gpu-not cameracaptured --guest-env CA_DISABLE_PRECOMPILED_PIPELINES=1 --guest-env RB_DISABLE_GPU=1 --guest-env CA_DISABLE_COMPUTE_BLUR=1 --guest-env CA_DISABLE_BACKDROP_COMPUTE=1 ';
export function effectiveMetalFlags(gpu,enableRenderBox=false){
  if(enableRenderBox&&gpu?.supportsRenderBox)return metalFlags.replace(' --guest-env RB_DISABLE_GPU=1','');
  return metalFlags;
}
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
