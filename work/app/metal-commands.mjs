import {syncXR} from './metal-xr.mjs';
import {generateMips} from './metal-mips.mjs';
import {depthState} from './metal-state.mjs';
import {Compute,computePipeline,prewarmChannelPipelines} from './metal-compute.mjs';
import {Render,transferTexture,copyTexture} from './metal-render.mjs';
import {VideoPass,createVideoSession} from './metal-video.mjs';
import {uploadLibrary,texture,pipeline,finishPipeline,sampler,heapTextureSize} from './metal-pipeline.mjs';
import {clearStale,clearTextureViews,pipelineLayout0,replaceMip} from './metal-view.mjs';
import {check,operations,view,u32,u64} from './metal-wire.mjs';

const SHADOW_MIN=16384,SHADOW_MAX=32<<20,SHADOW_CAP=96<<20;
// Zero turns texture reuse off.
const PARK_COUNT=128,PARK_BYTES=96<<20;
let syncEpochs=0;

const linearRepackWGSL=`
struct Params { rowWords: u32, height: u32, srcBase: u32, srcStride: u32, dstBase: u32, dstStride: u32 };
@group(0) @binding(0) var<storage,read> src: array<u32>;
@group(0) @binding(1) var<storage,read_write> dst: array<u32>;
@group(0) @binding(2) var<uniform> p: Params;
@compute @workgroup_size(16, 16) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= p.rowWords || id.y >= p.height) { return; }
  dst[p.dstBase + id.y * p.dstStride + id.x] = src[p.srcBase + id.y * p.srcStride + id.x];
}`;

export function prewarmCommandPipelines(gpu,owner){
  prewarmChannelPipelines(gpu,owner);
  if(!gpu?.createComputePipelineAsync||owner.linearRepackPipeline)return;
  try{
    const module=gpu.createShaderModule({code:linearRepackWGSL});
    gpu.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}})
      .then(p=>{owner.linearRepackPipeline??=p;})
      .catch(()=>{});
  }catch{}
}

// Merge overlapping accesses, leaving unrelated shared bytes untouched.
export function ranges(spans){
  const merged=[];
  for(const [offset,end] of spans.sort((a,b)=>a[0]-b[0])){
    const last=merged.at(-1);
    if(last&&offset<=last[1])last[1]=Math.max(last[1],end);
    else merged.push([offset,end]);
  }
  return merged;
}

export class MetalWait extends Error{
  constructor(event,value){
    super('wait on a future Metal event');
    this.event=event;this.value=value;
  }
}

export class MetalCommands{
  constructor(gpu,memory,log,compiler){
    Object.assign(this,{gpu,memory,log,compiler});
    this.objects=new Map();
    this.allocated=0;
    this._uPool=new Map();this._uCount=0;this._uBytes=0;
    this._fbPool=new Map();this._fbCount=0;this._fbBytes=0;
    this._samplePool=new Map();this._sampleCount=0;this._sampleBytes=0;
    this._sPool=new Map();this._sCount=0;this._sBytes=0;
    this._persistSlabs=[];
    this._persistFb=new Map();this._persistFbBytes=0;
    this._persistGamma=[];
    this._persistSample=new Map();this._persistSampleBytes=0;
    this._shadows=new Map();this._shadowBytes=0;
    this._parked=new Set();this._parkedBytes=0;this._stale=new Map();
    this._deferredTransients=[];this._deferredFlushTimer=null;
    this.overdrawCull=!!memory?.device?.overdrawCull;
    this.stats={overdrawCulled:0};
  }
  _dropShadow(b){
    if(!b?._shadow)return;
    this._shadowBytes-=b._shadow.byteLength;
    this._shadows.delete(b);
    if(b._shadowArenaOff>=0&&b._shadowArenaLen>0){
      this.memory?.link?.freeShadowArena?.(b._shadowArenaOff,b._shadowArenaLen);
    }
    b._shadow=null;b._shadowU32=null;b._shadowPages=null;b._shadowSeen=null;
    b._shadowArenaOff=-1;b._shadowArenaLen=0;
  }
  _ensureShadow(b){
    if(b._shadow){
      this._shadows.delete(b);
      this._shadows.set(b,b._shadow);
      return b._shadow;
    }
    const alloc=Math.ceil(b.size/4)*4;
    while(this._shadowBytes+alloc>SHADOW_CAP&&this._shadows.size){
      const oldest=this._shadows.keys().next().value;
      this._dropShadow(oldest);
    }
    const arenaAlloc=this.memory?.link?.allocShadowArena?.(alloc);
    if(arenaAlloc){
      b._shadow=arenaAlloc.bytes;
      b._shadowU32=arenaAlloc.u32;
      b._shadowArenaOff=arenaAlloc.off;
      b._shadowArenaLen=arenaAlloc.len;
      b._shadowPages=new Uint8Array(Math.ceil(b.size/4096));
      b._shadowSeen=new Uint32Array(b._shadowPages.length);
      this._shadows.set(b,arenaAlloc.bytes);
      this._shadowBytes+=alloc;
      return arenaAlloc.bytes;
    }
    const sh=new Uint8Array(alloc);
    b._shadow=sh;
    b._shadowU32=new Uint32Array(sh.buffer);
    b._shadowArenaOff=-1;
    b._shadowArenaLen=0;
    b._shadowPages=new Uint8Array(Math.ceil(b.size/4096));
    this._shadows.set(b,sh);
    this._shadowBytes+=alloc;
    return sh;
  }
  _invalidateShadowRange(b,start,end){
    b._uploadGen=(b._uploadGen||0)+1;
    const pages=b._shadowPages;
    if(!pages||end<=start)return;
    const p0=start>>>12,p1=Math.min(pages.length-1,(end-1)>>>12);
    if(p0<=p1)pages.fill(0,p0,p1+1);
  }
  queueDeferredTransients(items){
    if(!items.length)return;
    for(let i=0;i<items.length;i++)this._deferredTransients.push(items[i]);
    if(this._deferredTransients.length>=256){
      this.flushDeferredTransients();
    }else if(!this._deferredFlushTimer){
      this._deferredFlushTimer=setTimeout(()=>this.flushDeferredTransients(),1);
    }
  }
  flushDeferredTransients(fence){
    if(this._deferredFlushTimer){clearTimeout(this._deferredFlushTimer);this._deferredFlushTimer=null;}
    if(!this._deferredTransients.length)return fence;
    const batch=this._deferredTransients;
    this._deferredTransients=[];
    if(this._closed){
      for(const b of batch)b.destroy();
      return fence;
    }
    const timing=this.memory.device?.metalTiming;
    const start=timing&&!fence?performance.now():0;
    const done=fence??Promise.resolve(this.gpu.queue.onSubmittedWorkDone());
    if(timing){
      timing.transientBatches=(timing.transientBatches||0)+1;
      if(!fence)timing.transientFences=(timing.transientFences||0)+1;
    }
    done.then(()=>{
      if(timing&&!fence)timing.transientFenceMs=(timing.transientFenceMs||0)+performance.now()-start;
      for(const b of batch)this.releaseTransient(b);
    },()=>{
      for(const b of batch)b.destroy();
    });
    return done;
  }
  takeUniform(size){
    const list=this._uPool.get(size);
    if(list?.length){
      this._uCount--;this._uBytes-=size;
      const p=this.memory.device?.profile;
      if(p)p.recycledUniforms=(p.recycledUniforms||0)+1;
      return list.pop();
    }
    const buf=this.gpu.createBuffer({size,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    buf._poolU=size;
    return buf;
  }
  takeFbCopy(format,width,height,bpp){
    const key=format+'/'+width+'/'+height;
    const list=this._fbPool.get(key);
    const bytes=width*height*bpp;
    if(list?.length){
      this._fbCount--;this._fbBytes-=bytes;
      const p=this.memory.device?.profile;
      if(p)p.recycledFbCopies=(p.recycledFbCopies||0)+1;
      return list.pop();
    }
    const tex=this.gpu.createTexture({size:[width,height],format,
      usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
    tex._poolFb={key,bytes};
    return tex;
  }
  takeSampleTex(format,width,height,mips,slices,bytes){
    const key=[format,width,height,mips,slices].join('/');
    const list=this._samplePool.get(key);
    if(list?.length){
      this._sampleCount--;this._sampleBytes-=bytes;
      const p=this.memory.device?.profile;
      if(p)p.recycledSampleTex=(p.recycledSampleTex||0)+1;
      return list.pop();
    }
    const tex=this.gpu.createTexture({size:[width,height,slices],format,mipLevelCount:mips,
      usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
    tex._poolSample={key,bytes};
    return tex;
  }
  takeStorage(size){
    const list=this._sPool.get(size);
    if(list?.length){
      this._sCount--;this._sBytes-=size;
      return list.pop();
    }
    const buf=this.gpu.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.STORAGE});
    buf._poolS=size;
    return buf;
  }
  releaseTransient(item){
    if(this._closed){item.destroy();return;}
    if(item._poolU){
      const size=item._poolU;
      if(this._uCount<512&&this._uBytes+size<=4*1024*1024){
        let list=this._uPool.get(size);
        if(!list)this._uPool.set(size,list=[]);
        list.push(item);this._uCount++;this._uBytes+=size;
        return;
      }
    }else if(item._poolFb){
      const {key,bytes}=item._poolFb;
      if(this._fbCount<12&&this._fbBytes+bytes<=96*1024*1024){
        let list=this._fbPool.get(key);
        if(!list)this._fbPool.set(key,list=[]);
        list.push(item);this._fbCount++;this._fbBytes+=bytes;
        return;
      }
    }else if(item._poolSample){
      const {key,bytes}=item._poolSample;
      if(this._sampleCount<48&&this._sampleBytes+bytes<=64*1024*1024){
        let list=this._samplePool.get(key);
        if(!list)this._samplePool.set(key,list=[]);
        list.push(item);this._sampleCount++;this._sampleBytes+=bytes;
        return;
      }
    }else if(item._poolS){
      const size=item._poolS;
      if(this._sCount<8&&this._sBytes+size<=2*1024*1024){
        let list=this._sPool.get(size);
        if(!list)this._sPool.set(size,list=[]);
        list.push(item);this._sCount++;this._sBytes+=size;
        return;
      }
    }
    clearTextureViews(item);
    item.destroy();
  }
  getRenderUniformSlab(index,size){
    if(index<24){
      let buf=this._persistSlabs[index];
      if(buf&&buf._persistSize>=size){
        const p=this.memory.device?.profile;
        if(p)p.recycledUniforms=(p.recycledUniforms||0)+1;
        return {buffer:buf,persistent:true};
      }
      if(buf)buf.destroy();
      let cap=65536;
      while(cap<size)cap*=2;
      buf=this.gpu.createBuffer({size:cap,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
      buf._persistSize=cap;
      this._persistSlabs[index]=buf;
      return {buffer:buf,persistent:true};
    }
    return {buffer:this.takeUniform(size),persistent:false};
  }
  getRenderFbCopy(format,width,height,bpp,scratch){
    const key=format+'/'+width+'/'+height;
    const hit=this._persistFb.get(key);
    if(hit){
      this._persistFb.delete(key);
      this._persistFb.set(key,hit);
      const p=this.memory.device?.profile;
      if(p)p.recycledFbCopies=(p.recycledFbCopies||0)+1;
      return {tex:hit.tex,persistent:true};
    }
    const bytes=width*height*bpp;
    if(bytes<=32*1024*1024){
      while((this._persistFb.size>=16||this._persistFbBytes+bytes>128*1024*1024)&&this._persistFb.size){
        const [oldKey,old]=this._persistFb.entries().next().value;
        this._persistFb.delete(oldKey);
        this._persistFbBytes-=old.bytes;
        clearTextureViews(old.tex);
        if(scratch)scratch.push(old.tex);
        else old.tex.destroy();
      }
      const tex=this.gpu.createTexture({size:[width,height],format,
        usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
      this._persistFb.set(key,{tex,bytes});
      this._persistFbBytes+=bytes;
      return {tex,persistent:true};
    }
    return {tex:this.takeFbCopy(format,width,height,bpp),persistent:false};
  }
  getRenderGammaStorage(index,size){
    if(index<8&&size===131072){
      let buf=this._persistGamma[index];
      if(buf)return {buffer:buf,persistent:true};
      buf=this.gpu.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.STORAGE});
      this._persistGamma[index]=buf;
      return {buffer:buf,persistent:true};
    }
    return {buffer:this.takeStorage(size),persistent:false};
  }
  getRenderSampleTex(key,format,width,height,mips,slices,bytes,scratch){
    const hit=this._persistSample.get(key);
    if(hit){
      this._persistSample.delete(key);
      this._persistSample.set(key,hit);
      const p=this.memory.device?.profile;
      if(p)p.recycledSampleTex=(p.recycledSampleTex||0)+1;
      return {tex:hit.tex,persistent:true};
    }
    if(bytes<=16*1024*1024){
      while((this._persistSample.size>=384||this._persistSampleBytes+bytes>160*1024*1024)&&this._persistSample.size){
        const [oldKey,old]=this._persistSample.entries().next().value;
        this._persistSample.delete(oldKey);
        this._persistSampleBytes-=old.bytes;
        clearTextureViews(old.tex);
        if(scratch)scratch.push(old.tex);
        else old.tex.destroy();
      }
      const tex=this.gpu.createTexture({size:[width,height,slices],format,mipLevelCount:mips,
        usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
      this._persistSample.set(key,{tex,bytes});
      this._persistSampleBytes+=bytes;
      return {tex,persistent:true};
    }
    return {tex:this.takeSampleTex(format,width,height,mips,slices,bytes),persistent:false};
  }
  // QuartzCore destroys and re-creates its offscreen targets every frame. Hand
  // the next one of the same shape the old WebGPU texture along with its views,
  // so the bind groups that use them stay cached.
  parkTexture(a,bytes){
    this._stale.delete(a);
    if(!a?.pool||this._closed||bytes>32<<20)return false;
    this._parked.add({key:a.pool,place:a.place,handle:a.handle,synced:a._linearSynced,bytes});
    this._parkedBytes+=bytes;
    for(const entry of this._parked){
      if(this._parked.size<=PARK_COUNT&&this._parkedBytes<=PARK_BYTES)break;
      this.dropParked(entry);
    }
    return true;
  }
  dropParked(entry){
    this._parked.delete(entry);this._parkedBytes-=entry.bytes;
    clearTextureViews(entry.handle);
    entry.handle.destroy();
  }
  // Prefer the texture that last sat at this heap or buffer offset.
  takeTexture(key,place){
    let hit;
    for(const entry of this._parked){
      if(entry.key!==key)continue;
      if(entry.place===place){hit=entry;break;}
      hit??=entry;
    }
    if(!hit)return;
    this._parked.delete(hit);this._parkedBytes-=hit.bytes;
    const p=this.memory.device?.profile;
    if(p)p.recycledTextures=(p.recycledTextures||0)+1;
    return hit;
  }
  disposeTransients(){
    this._closed=true;
    for(const entry of this._parked)this.dropParked(entry);
    if(this._deferredFlushTimer){clearTimeout(this._deferredFlushTimer);this._deferredFlushTimer=null;}
    for(const b of this._deferredTransients)b.destroy();
    this._deferredTransients=[];
    for(const b of this._persistSlabs)if(b)b.destroy();
    for(const {tex} of this._persistFb.values()){clearTextureViews(tex);tex.destroy();}
    for(const b of this._persistGamma)if(b)b.destroy();
    for(const {tex} of this._persistSample.values()){clearTextureViews(tex);tex.destroy();}
    this._persistSlabs=[];
    this._persistFb.clear();this._persistFbBytes=0;
    this._persistGamma=[];
    this._persistSample.clear();this._persistSampleBytes=0;
    for(const b of Array.from(this._shadows.keys()))this._dropShadow(b);
    for(const list of this._uPool.values())for(const b of list)b.destroy();
    for(const list of this._fbPool.values())for(const t of list){clearTextureViews(t);t.destroy();}
    for(const list of this._samplePool.values())for(const t of list){clearTextureViews(t);t.destroy();}
    for(const list of this._sPool.values())for(const b of list)b.destroy();
    this._uPool.clear();this._uCount=0;this._uBytes=0;
    this._fbPool.clear();this._fbCount=0;this._fbBytes=0;
    this._samplePool.clear();this._sampleCount=0;this._sampleBytes=0;
    this._sPool.clear();this._sCount=0;this._sBytes=0;
  }
  // An app transition can retain multiple 23 MiB half-float surfaces in
  // addition to both screens. Bound their combined cost across clients.
  get capacity(){
    let available=1024*1024*1024;
    for(const c of this.memory.device?.clients?.values()??[]){
      if(c.commands!==this)available-=c.commands.allocated;
    }
    return Math.min(available,768<<20);
  }
  // The relay serializes submissions. A transition can borrow unused
  // space from the submitting client until the command buffer retires.
  // Keep the original 64 MiB allowance even on a fully allocated device.
  get temporaryCapacity(){
    return (64<<20)+Math.max(0,Math.min(128<<20,this.capacity-this.allocated));
  }
  // WebGPU doesn't expose explicit device heaps. Back each live,
  // non-overlapping allocation separately and charge the actual storage
  // once. Hold the placement until the resource's destroy message.
  place(heapId,offset,length){
    const heap=this.objects.get(heapId);
    check(heap?.kind==='heap'&&length>0&&offset+length<=heap.length,'heap range');
    for(const entry of heap.placements)
      check(offset>=entry.end||offset+length<=entry.offset,'overlapping heap placement');
    return {heap,offset,end:offset+length};
  }
  remove(id){
    const object=this.objects.get(id);
    if(!object)return;
    this.memory.listeners?.delete(id);
    this.objects.delete(id);
    if(object.allocation&&--object.allocation.refs)return;
    this._dropShadow(object);
    object.gpuResident=false;
    this.memory.device?.display?.release(object);
    if(!this.parkTexture(object.allocation,object.size)){
      clearTextureViews(object.handle);
      object.handle?.destroy();
    }
    object.placement?.heap.placements.delete(object.placement);
    this.allocated-=object.size;
  }
  async flushResident(surface=0){
    const toFlush=[];
    for(const obj of this.objects.values()){
      if(obj.kind==='buffer'&&obj.gpuResident&&obj.at&&obj.gpuResidentRange&&
         (!surface||obj.gpuResidentSurface===surface)){
        toFlush.push(obj);
      }
    }
    if(!toFlush.length)return;
    const gpu=this.gpu,pool=this.memory.device?.readbacks;
    const encoder=gpu.createCommandEncoder();
    const maps=[];
    for(const b of toFlush){
      const [start,end]=b.gpuResidentRange;
      const size=Math.ceil((end-start)/4)*4;
      const to=pool?.take(size)??gpu.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      encoder.copyBufferToBuffer(b.handle,start,to,0,size);
      maps.push([b,start,end-start,to]);
    }
    gpu.queue.submit([encoder.finish()]);
    await Promise.all(maps.map(([,,,to])=>to.mapAsync(GPUMapMode.READ)));
    for(const [b,start,n,to] of maps){
      try{
        const mapped=new Uint8Array(to.getMappedRange(),0,n);
        const meta=b.gpuResidentMeta;
        if(b.gpuResidentPaddingUntouched&&meta&&meta.pitch>meta.row&&meta.height>1&&meta.offset>=start&&
           meta.offset+(meta.height-1)*meta.pitch+meta.row<=start+n){
          const merged=new Uint8Array(await this.memory.read(b.at+start,n));
          const base=meta.offset-start;
          for(let y=0;y<meta.height;y++){
            const p=base+y*meta.pitch;
            merged.set(mapped.subarray(p,p+meta.row),p);
          }
          await this.memory.write(b.at+start,merged);
        }else{
          await this.memory.write(b.at+start,mapped);
        }
        b.gpuResident=false;
        b.gpuResidentPaddingUntouched=false;
        this._dropShadow(b);
      }finally{
        to.unmap();
        if(pool)pool.release(to);else to.destroy();
      }
    }
  }
  close(){
    for(const id of this.objects.keys())this.remove(id);
    this._shadows.clear();this._shadowBytes=0;
    this.disposeTransients();
    this._prevMicroDone=null;
    this.linearStaging?.destroy();
    this.linearStaging=null;
  }
  async control(bytes,seq,cap){
    const okLen=bytes.length>=24;
    const v=okLen?view(bytes):null,op=okLen?u32(v,0):0,id=okLen?u64(v,16):0;
    const had=okLen&&this.objects.has(id);
    const res=await this._control(bytes,seq,cap);
    if(okLen&&!had&&op!==513&&op!==536&&op!==538&&op!==530&&op!==524&&op!==531){
      const created=this.objects.get(id);
      if(created){
        created._create={op,bytes:Uint8Array.from(bytes),seq,cap};
        const depIds=[];
        if(op===525&&bytes.length>=40)depIds.push(u64(v,24),u64(v,32));
        else if((op===526||op===518||op===535)&&bytes.length>=32)depIds.push(u64(v,24));
        else if(op===519&&bytes.length>=48)depIds.push(u64(v,40));
        else if((op===520||op===521||op===539)&&bytes.length>=40)depIds.push(u64(v,32));
        if(depIds.length){
          const deps=[];
          for(const depId of depIds){
            if(!depId||depId===id||deps.some(([x])=>x===depId))continue;
            const depObj=this.objects.get(depId);
            if(depObj)deps.push([depId,depObj]);
          }
          if(deps.length)created._deps=deps;
        }
        if(created.allocation&&!created.allocation.create){
          created.allocation.create=created._create;
          created.allocation.ownerId=id;
        }
      }
    }
    return res;
  }
  async _control(bytes,seq,cap){
    const v=view(bytes),op=u32(v,0),id=u64(v,16);
    check(bytes.length>=24&&bytes.length%8===0,'control length');
    check(Math.floor(id/2**40)===this.memory.id,'resource namespace');
    if(op===536)return heapTextureSize(this,v,seq);
    if(op===513){this.remove(id);return;}
    if(op===538){
      const event=this.objects.get(id);
      check(event?.kind==='event'&&event.shared&&bytes.length===32,'invalid shared event');
      const value=v.getBigUint64(24,true);
      if(value>event.value){
        event.value=value;
        await this.memory.device?.changed(event,this.memory,id);
      }
      return;
    }
    if(op===530||op===524||op===531)return uploadLibrary(this,op,id,bytes,seq);
    check(!this.objects.has(id)&&this.objects.size<2048,'invalid object');
    if(op===522)return sampler(this,id,v,seq);
    if(op===523){this.objects.set(id,depthState(v));return;}
    if(op===526)return computePipeline(this,id,bytes,seq);
    if(op===525)return pipeline(this,id,bytes,seq);
    if(op>=519&&op<=521||op===535||op===539)return texture(this,id,v,op);
    if(op===527||op===528){
      check(bytes.length===(op===528?32:24),'event size');
      this.objects.set(id,{kind:'event',shared:op===528,size:0,value:op===528?v.getBigUint64(24,true):0n});
      return;
    }
    if(op===529){this.objects.set(id,{kind:'fence',size:0});return;}
    if(op===541){createVideoSession(this,id,v);return;}
    if(op===514||op===515){
      const shared=op===515;
      const at=shared?u64(v,32):0,length=u64(v,shared?40:32);
      const type=u32(v,shared?52:44);
      check(v.byteLength===(shared?56:48)&&type<=1&&length>0&&length<=2**32,'heap descriptor');
      if(shared)this.memory.validate(at,length);
      this.objects.set(id,{kind:'heap',size:0,at,length,shared,type,placements:new Set()});return;
    }
    if(op===517||op===516||op===518){
      const size=u64(v,op===516?32:40);
      const maxBuffer=Math.min(64<<20,this.gpu.limits?.maxStorageBufferBindingSize??(128<<20));
      check(size>0&&size<=maxBuffer&&this.allocated+size<=this.capacity,'buffer limit '+size);
      let at=op===516?0:u64(v,32);
      let placement;
      if(op===518){
        placement=this.place(u64(v,24),at,size);
        const {heap}=placement;
        at=heap.shared?heap.at+at:0;
      }
      if(at)this.memory.validate(at,size);
      const usage=GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST|GPUBufferUsage.VERTEX|GPUBufferUsage.INDEX|GPUBufferUsage.UNIFORM|GPUBufferUsage.STORAGE|(GPUBufferUsage.INDIRECT||0);
      const handle=this.gpu.createBuffer({size:Math.ceil(size/4)*4,usage});
      placement?.heap.placements.add(placement);
      this.objects.set(id,{kind:'buffer',handle,at,size,placement});
      this.allocated+=size;return;
    }
    throw Error('unsupported resource '+op);
  }
  async execute(bytes){
    const profile=this.memory.device?.profile;
    const timing=this.memory.device?.metalTiming;
    const pool=this.memory.device?.readbacks;
    let reusable=false,submitted=false;
    const link=this.memory.link;
    if(link)link.syncEpoch=++syncEpochs;
    const start=profile?performance.now():0;
    const gpu=this.gpu,ops=operations(bytes);
    const signals=new Map(),values=new Map(),glass=new Set();
    let scratchBytes=0,transfers=0;
    const buffers=new Map(),dirty=new Map(),scratch=[],readbacks=[],asyncDisplay=[],stagedGpu=new Map();
    let asyncTransferred=false;
    const getRaw=(id,offset,n,write=false,texels=false)=>{
      const b=this.objects.get(id);
      check(b?.kind==='buffer'&&n>0&&offset+n<=b.size&&(texels||!(offset%4||n%4)),'buffer range');
      if(b.at){
        // Queue transfers must be whole words. Keep the extra bytes on
        // the GPU side only, even when a heap buffer is just one byte.
        const first=offset-offset%4,last=Math.min(b.size,Math.ceil((offset+n)/4)*4);
        const record=spans=>{
          if(!spans.has(b))spans.set(b,[]);
          spans.get(b).push([first,last]);
        };
        if(!write||first!==offset||last!==offset+n)record(buffers);
        if(write)record(dirty);
      }
      return b.handle;
    };
    // Keep linear textures resident in WebGPU across passes of one command
    // buffer, deferring writeback until an aliasing buffer access or submit.
    const resident=new Map();
    const overlaps=(b1,lo1,hi1,b2,lo2,hi2)=>b1===b2?lo1<hi2&&lo2<hi1:
      !!(b1.at&&b2.at&&b1.at+lo1<b2.at+hi2&&b2.at+lo2<b1.at+hi1);
    const linearBounds=t=>{
      const b=this.objects.get(t.linear.id);
      check(b?.kind==='buffer','buffer range');
      const lo=t.linear.offset;
      const hi=t.xr?t.linear.end:lo+t.linear.pitch*(t.height-1)+t.width*t.bpp;
      return {b,lo,hi};
    };
    const flushOverlapping=(b,lo,hi,except=null)=>{
      if(!resident.size||!b)return;
      for(const [handle,entry] of resident){
        if(handle===except||!entry.dirty)continue;
        if(overlaps(b,lo,hi,entry.b,entry.lo,entry.hi)){
          emitSync(entry.t,true);
          entry.dirty=false;
        }
      }
    };
    const invalidateOverlapping=(b,lo,hi,except=null)=>{
      if(!resident.size||!b)return;
      flushOverlapping(b,lo,hi,except);
      for(const [handle,entry] of resident){
        if(handle===except)continue;
        if(overlaps(b,lo,hi,entry.b,entry.lo,entry.hi))resident.delete(handle);
      }
    };
    const flushAll=()=>{
      for(const entry of resident.values()){
        if(entry.dirty){
          emitSync(entry.t,true);
          entry.dirty=false;
        }
      }
    };
    const get=(id,offset,n,write=false,texels=false)=>{
      const b=this.objects.get(id);
      if(b?.kind==='buffer'&&resident.size){
        if(write)invalidateOverlapping(b,offset,offset+n);
        else flushOverlapping(b,offset,offset+n);
      }
      return getRaw(id,offset,n,write,texels);
    };
    const temporaryLimit=this.temporaryCapacity;
    const reserve=n=>{
      scratchBytes+=n;
      check(scratchBytes<=temporaryLimit,'temporary GPU memory limit '+scratchBytes+'/'+temporaryLimit);
    };
    const budget=count=>{
      transfers+=count;
      check(transfers<=16384,'linear transfer limit');
    };
    const encoder=gpu.createCommandEncoder({label:'Guest MTLCommandBuffer'});
    // Same-subresource blits need a temporary snapshot in WebGPU. The two
    // copies are consecutive, so one staging allocation serves a whole atlas.
    let staging;
    const snapshotBuffer=size=>{
      budget(2);
      if(!staging||staging.size<size){
        reserve(size);
        staging=gpu.createBuffer({size,usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});
        scratch.push(staging);
      }
      return staging;
    };
    // Compressed CPU uploads on GPUs missing ASTC. Stage the expanded
    // pixels at the original blit position, so earlier draws see the old
    // texture. Never decode stale bytes from a GPU-written source.
    const expand=async(b,offset,span,pitch,w,h,image,block)=>{
      check(b?.kind==='buffer'&&b.at&&span>0&&offset+span<=b.size,'ASTC needs a shared upload buffer');
      flushOverlapping(b,offset,offset+span);
      const start=b.at+offset;
      for(const [object,writes] of dirty)for(const [lo,hi] of writes)
        check(object.at+lo>=start+span||object.at+hi<=start,'ASTC upload after an overlapping GPU write');
      const bytesPerRow=Math.ceil(w/64)*256,size=bytesPerRow*h;
      const source=await this.memory.read(start,span);
      const before=profile?performance.now():0;
      const usedGpu=!!this.memory.device.gpuAstcDecoder?.(encoder,source,w,h,pitch,image,block,scratch,reserve);
      if(!usedGpu){
        reserve(size);
        const pixels=this.memory.device.astcDecoder(source,w,h,pitch,block);
        check(pixels.length===size,'ASTC pixel size');
        const buffer=gpu.createBuffer({size,usage:GPUBufferUsage.COPY_SRC,mappedAtCreation:true});
        scratch.push(buffer);
        new Uint8Array(buffer.getMappedRange()).set(pixels);
        buffer.unmap();
        encoder.copyBufferToTexture({buffer,bytesPerRow},image,[w,h,1]);
      }
      if(profile){
        profile.astcUploads=(profile.astcUploads||0)+1;
        profile.astcMs=(profile.astcMs||0)+performance.now()-before;
        if(usedGpu)profile.astcGpuUploads=(profile.astcGpuUploads||0)+1;
      }
      if(!this.usedAstcDecoder){
        this.usedAstcDecoder=true;
        this.log((usedGpu?'WebGPU compute':'WASM')+' decoded ASTC '+block+'x'+block+' upload '+w+'x'+h);
      }
    };
    // A linear Metal texture aliases an MTLBuffer. Synchronize at encoder
    // boundaries in GPU order. Only shared, modified buffers are mapped back.
    const display=this.memory.device?.display;
    const writesForDisplay=new Map();
    const collectPadding=this.memory.device?.collectPadding;
    const candidates=[];
    const emitSync=(t,write)=>{
      const {id,offset,pitch}=t.linear;
      const row=t.width*(t.xr?(t.xr64?8:4):t.bpp);
      const span=t.xr?t.linear.end-offset:pitch*(t.height-1)+row;
      // Only a complete, single-plane write can skip the upload. Defer
      // that decision until every other use in the command is known.
      const owner=this.objects.get(id);
      const isolated=!!(collectPadding&&write&&owner?.at&&t.linear.surface&&
        !t.linear.stride&&row>=1024&&t.height>1&&pitch>=row&&
        !((offset|span|row|pitch)&3)&&(pitch-row)*(t.height-1)<=4<<20);
      if(isolated)candidates.push([owner,{buffer:owner,offset,row,pitch,height:t.height,span,id}]);
      if(t.xr)return syncXR(this,t,write,getRaw,encoder,scratch,reserve,isolated);
      // The IOSurface row padding belongs to the guest, too.
      if(!isolated&&write&&pitch>row&&t.height>1)getRaw(id,offset,span,false,true);
      const buffer=getRaw(id,offset,span,write,true);
      const rows=pitch%256===0?t.height:1;
      const alignedPitch=Math.ceil(row/256)*256,alignedSize=alignedPitch*t.height;
      const maxStorage=gpu.limits?.maxStorageBufferBindingSize??(128<<20);
      if(rows===1&&t.height>1&&!((offset|pitch|row)&3)&&alignedSize<=Math.min(64<<20,maxStorage)&&
        buffer.size<=maxStorage&&(buffer.usage&GPUBufferUsage.STORAGE)&&gpu.createComputePipeline){
        // Repack unaligned linear IOSurfaces with one full-image copy and one
        // compute pass instead of issuing thousands of single-row WebGPU copies.
        budget(2);
        const ownerDev=this.memory.device??this;
        const pipeline=ownerDev.linearRepackPipeline??=gpu.createComputePipeline({layout:'auto',
          compute:{module:gpu.createShaderModule({code:linearRepackWGSL}),entryPoint:'main'}});
        if(!this.linearStaging||this.linearStaging.size<alignedSize){
          if(this.linearStaging)scratch.push(this.linearStaging);
          this.linearStaging=gpu.createBuffer({size:alignedSize,
            usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});
        }
        const stagingBuf=this.linearStaging;
        reserve(32);
        const rowWords=row>>>2,pitchWords=pitch>>>2,alignedWords=alignedPitch>>>2,offWords=offset>>>2;
        const pVals=write?
          [rowWords,t.height,0,alignedWords,offWords,pitchWords]:
          [rowWords,t.height,offWords,pitchWords,0,alignedWords];
        let params;
        if(typeof gpu.queue?.writeBuffer==='function'){
          params=this.takeUniform(32);
          scratch.push(params);
          gpu.queue.writeBuffer(params,0,new Uint32Array(pVals));
        }else{
          params=gpu.createBuffer({size:32,usage:GPUBufferUsage.UNIFORM,mappedAtCreation:true});
          scratch.push(params);
          new Uint32Array(params.getMappedRange()).set(pVals);
          params.unmap();
        }
        const dispatch=()=>{
          const group=gpu.createBindGroup({layout:pipelineLayout0(pipeline),entries:[
            {binding:0,resource:{buffer:write?stagingBuf:buffer}},
            {binding:1,resource:{buffer:write?buffer:stagingBuf}},
            {binding:2,resource:{buffer:params}}]});
          const pass=encoder.beginComputePass();
          pass.setPipeline(pipeline);pass.setBindGroup(0,group);
          pass.dispatchWorkgroups(Math.ceil(rowWords/16),Math.ceil(t.height/16));
          pass.end();
        };
        const img={texture:t.handle,origin:[0,0,0]};
        const lin={buffer:stagingBuf,offset:0,bytesPerRow:alignedPitch};
        if(write){
          encoder.copyTextureToBuffer(img,lin,[t.width,t.height]);
          dispatch();
        }else{
          dispatch();
          encoder.copyBufferToTexture(lin,img,[t.width,t.height]);
        }
        return;
      }
      budget(t.height/rows);
      for(let y=0;y<t.height;y+=rows){
        const src={buffer,offset:offset+y*pitch,bytesPerRow:rows>1?pitch:undefined};
        const dst={texture:t.handle,origin:[0,y,0]};
        if(write)encoder.copyTextureToBuffer(dst,src,[t.width,rows]);
        else encoder.copyBufferToTexture(src,dst,[t.width,rows]);
      }
    };
    const linearSyncs=[];
    const hasDirtyOverlap=(b,lo,hi)=>{
      for(const [db,writes] of dirty){
        for(const [dlo,dhi] of writes)if(overlaps(b,lo,hi,db,dlo,dhi))return true;
      }
      return false;
    };
    const allShadowPagesValid=(b,lo,hi)=>{
      const pages=b._shadowPages;
      if(!pages||hi<=lo)return false;
      const p0=lo>>>12,p1=(hi-1)>>>12;
      if(p1>=pages.length)return false;
      for(let p=p0;p<=p1;p++)if(!pages[p])return false;
      return true;
    };
    const readSync=(id,offset,len)=>{
      if(len<=0||offset<0)return null;
      const b=this.objects.get(id);
      if(!b||b.kind!=='buffer'||!b.at||b.gpuResident||offset+len>b.size)return null;
      if(hasDirtyOverlap(b,offset,offset+len))return null;
      if(resident.size){
        for(const entry of resident.values()){
          if(entry.dirty&&overlaps(b,offset,offset+len,entry.b,entry.lo,entry.hi))return null;
        }
      }
      const lnk=this.memory?.link;
      if(!lnk||!lnk.directActive||!lnk.directVerified||!lnk.ramBytes||lnk._inOwnZero>0)return null;
      const at=b.at+offset;
      if(at<0||at+len>(256<<20))return null;
      const gen=lnk._checkEvict();
      const table=lnk.pfnTables.get(this.memory.id);
      if(!table)return null;
      const p0=at>>>12,p1=(at+len-1)>>>12;
      for(let p=p0;p<=p1;p++)if(!table[p])return null;
      const out=new Uint8Array(len);
      if(!lnk._copyFromRam(table,at,len,out,0))return null;
      if(Atomics.load(lnk.evictGen,0)!==gen){
        lnk._checkEvict();
        return null;
      }
      return out;
    };
    this._readSync=readSync;
    // Textures are only reused between command buffers, so old pixels can be
    // cleared ahead of this one, even after a pass has written part of a level.
    let prologue;
    const refresh=(t,write)=>{
      const a=t.allocation,levels=((1<<(write===false?t.mips:1))-1)<<(t.baseMip??0);
      if(!(a.stale&levels))return;
      // Reading a linear texture uploads all of it first.
      if(!t.linear||write!==false){
        clearStale(prologue??=gpu.createCommandEncoder({label:'Reused texture reset'}),a,levels);
        if(profile)profile.staleClears=(profile.staleClears||0)+1;
      }
      a.stale&=~levels;
    };
    const sync=(t,write)=>{
      if(t.allocation?.stale)refresh(t,write);
      if(!t.linear)return;
      if(write===null){
        if(t.allocation)t.allocation._linearSynced=null;
        const entry=resident.get(t.handle);
        if(entry){
          if(entry.dirty){
            emitSync(entry.t,true);
            entry.dirty=false;
          }
          resident.delete(t.handle);
        }
        return;
      }
      const {b,lo,hi}=linearBounds(t);
      if(write){
        if(t.allocation)t.allocation._linearSynced=null;
        if(display&&t.linear.surface){
          writesForDisplay.set(t.linear.surface,{surface:t.linear.surface,buffer:b,linear:t.linear,
            allocation:t.allocation,width:t.width,height:t.height,texture:t});
        }
        invalidateOverlapping(b,lo,hi,t.handle);
        const entry=resident.get(t.handle);
        if(entry){entry.dirty=true;entry.t=t;}
        else resident.set(t.handle,{t,b,lo,hi,dirty:true});
        return;
      }
      if(resident.has(t.handle)){
        if(profile)profile.residentHits=(profile.residentHits||0)+1;
        return;
      }
      flushOverlapping(b,lo,hi,t.handle);
      const prev=t.allocation?._linearSynced;
      if(prev&&!t.xr&&!t.ycbcr&&b.at&&!b.gpuResident&&b._shadow&&
         prev.buf===b&&prev.lo===lo&&prev.hi===hi&&prev.pitch===t.linear.pitch&&
         prev.width===t.width&&prev.height===t.height&&prev.gen===(b._uploadGen||0)&&
         !hasDirtyOverlap(b,lo,hi)&&allShadowPagesValid(b,lo,hi)&&
         this.memory.link?.tryCompareBufferShadow?.(this.memory.id,b.at+lo,b._shadow,b._shadowU32,lo,hi-lo,b._shadowArenaOff??-1,b._shadowSeen)===true){
        resident.set(t.handle,{t,b,lo,hi,dirty:false});
        if(profile)profile.linearSyncSkipped=(profile.linearSyncSkipped||0)+1;
        return;
      }
      if(t.allocation)t.allocation._linearSynced=null;
      emitSync(t,false);
      resident.set(t.handle,{t,b,lo,hi,dirty:false});
      if(!t.xr&&!t.ycbcr&&t.allocation&&b.at&&b.size>=SHADOW_MIN&&b.size<=SHADOW_MAX){
        linearSyncs.push([t,b,lo,hi]);
      }
    };
    const useScope=!this.memory.device?.fastGpuSubmit;
    let render,compute,video,wait,active=0,scope=useScope;
    if(useScope)gpu.pushErrorScope('validation');
    try{
      for(const [op,v] of ops){
        const q=i=>u64(v,i*8);
        if(op===5||op===6){
          const id=q(0),event=this.objects.get(id),value=v.getBigUint64(8,true);
          check(!active&&v.byteLength===16&&event?.kind==='event','event operation');
          // Imported handles can name the same timeline under different IDs.
          const current=values.get(event)??event.value;
          if(op===6){
            if(current<value){
              wait=new MetalWait(event,value);
              if(!signals.size)throw wait;
              // The display can be waiting on an earlier signal in this
              // same command buffer. Submit that prefix, including all
              // dirty shared ranges, before parking at this wait.
              wait.offset=v.byteOffset-bytes.byteOffset-8;
              break;
            }
          }
          else if(value>current){
            values.set(event,value);
            signals.set(id,value);
          }
          check(signals.size<=64,'event limit');
          continue;
        }
        if(op===3){check(!active&&!v.byteLength,'nested encoder');active=op;continue;}
        if(op===2){
          check(!active,'nested compute');active=2;
          compute=new Compute(v,this,get,encoder,scratch,sync,reserve);continue;
        }
        if(op===1){
          check(!active,'nested render');active=1;
          render=new Render(v,this,get,encoder,scratch,sync,reserve);continue;
        }
        if(op===9){
          check(!active,'nested video');active=9;
          video=new VideoPass(v,this,sync);continue;
        }
        if(op===4){
          check(active&&!v.byteLength,'encoder end');
          if(active===1){
            render.end();
            for(const {pipe} of render.draws)if(pipe.glassProgram)glass.add(pipe.glassProgram);
          }
          if(active===9)video=null;
          active=0;continue;
        }
        if(active===1){
          if(op>=4102&&op<=4109&&render.pipeline?.deferred)await finishPipeline(render.pipeline,profile);
          render.op(op,v);continue;
        }
        if(active===2){const pending=compute.op(op,v,dirty);if(pending)await pending;continue;}
        if(active===9){
          // Decoded planes go straight to the queue, so the reset must too.
          for(const i of [3,4]){
            const plane=this.objects.get(q(i));
            if(plane?.allocation?.stale)refresh(plane,true);
          }
          if(prologue){gpu.queue.submit([prologue.finish()]);prologue=null;}
          await video.op(op,v);continue;
        }
        check(active===3,'unsupported encoder '+op);
        switch(op){
          case 12289:case 12290:case 12291:case 12292:{
            const pending=transferTexture(op,v,this.objects,get,encoder,sync,budget,expand);
            if(pending)await pending;
            break;
          }
          case 12293:case 12294:case 12295:
            copyTexture(op,v,this.objects,encoder,sync,snapshotBuffer);break;
          case 12301:{
            check(v.byteLength===8,'mipmap descriptor');
            const mt=this.objects.get(q(0));
            if(mt?.allocation){
              mt.allocation._linearSynced=null;
              for(let mip=1;mip<mt.mips;mip++)replaceMip(mt,mip);
              refresh(mt,false);
            }
            generateMips(this,encoder,mt,budget,scratch,reserve);break;
          }
          // Shared resources are synchronized on submission. WebGPU manages
          // CPU/GPU layout transitions and has no separate managed copy.
          case 12304:case 12305:case 12306:case 12307:case 12311:{
            const t=this.objects.get(q(0)),sub=op%2===1;
            check(t?.kind==='texture'&&(sub?v.byteLength===24&&q(1)<t.slices&&q(2)<t.mips:v.byteLength===8),'texture synchronization');
            break;
          }
          case 12310:{
            const resource=this.objects.get(q(0));
            check(v.byteLength===16&&resource&&resource.kind===[null,'buffer','texture'][q(1)],'resource synchronization');
            break;
          }
          case 12312:case 12313:
            // Fence ordering in this device is serialized with each submit.
            check(this.objects.get(q(0))?.kind==='fence','unknown fence');break;
          case 12288:{
            check(v.byteLength===40&&q(0)!==q(1),'buffer copy');
            encoder.copyBufferToBuffer(get(q(0),q(2),q(4)),q(2),get(q(1),q(3),q(4),true),q(3),q(4));
            break;
          }
          case 12297:case 12298:{
            check(v.byteLength===32,'invalid fill');
            const buffer=get(q(0),q(1),q(2),true),value=op===12298?u32(v,24):v.getUint8(24)*0x01010101;
            if(!value)encoder.clearBuffer(buffer,q(1),q(2));
            else{
              reserve(q(2));
              const from=gpu.createBuffer({size:q(2),usage:GPUBufferUsage.COPY_SRC,mappedAtCreation:true});
              scratch.push(from);
              new Uint32Array(from.getMappedRange()).fill(value);from.unmap();
              encoder.copyBufferToBuffer(from,0,buffer,q(1),q(2));
            }
            break;
          }
          default:throw Error('unsupported blit '+op);
        }
      }
      check(!active,'unclosed encoder');
      flushAll();
      const encoded=profile?performance.now():0;
      const gpuResidentEnabled=!!this.memory.device?.gpuResident;
      const displayByBuf=new Map();
      if(display&&gpuResidentEnabled&&!wait){
        for(const [surface,info] of writesForDisplay){
          if(info.buffer?.at&&info.linear?.scanout&&info.width===display.w&&info.height===display.h&&
             display.presentedSurfaces?.has(surface)&&!display.multiClientSurfaces?.has(surface)){
            displayByBuf.set(info.buffer,info);
          }
        }
      }
      const restoreRows=new Map();
      for(const [b,r] of candidates){
        const writes=dirty.get(b);
        if(b.gpuResident)continue;
        if(buffers.has(b)||writes?.length!==1||writes[0][0]!==r.offset||writes[0][1]!==r.offset+r.span){
          getRaw(r.id,r.offset,r.span,false,true);
          continue;
        }
        if(displayByBuf.has(b)){
          b.gpuResidentMeta={offset:r.offset,row:r.row,pitch:r.pitch,height:r.height};
          b.gpuResidentPaddingUntouched=r.pitch>r.row;
          if(profile){
            profile.isolatedRasters=(profile.isolatedRasters||0)+1;
            profile.omittedUploadBytes=(profile.omittedUploadBytes||0)+r.row*r.height;
          }
          continue;
        }
        if(r.pitch>r.row){
          reserve((r.pitch-r.row)*(r.height-1));
          restoreRows.set(b,await collectPadding(this.memory,r));
        }
        if(profile){
          profile.isolatedRasters=(profile.isolatedRasters||0)+1;
          profile.omittedUploadBytes=(profile.omittedUploadBytes||0)+r.row*r.height;
        }
      }
      const spans=[],uploads=[];
      for(const [b,reads] of buffers){
        if(b.gpuResident){
          if(profile){
            profile.residentUploadsOmitted=(profile.residentUploadsOmitted||0)+1;
            profile.residentOmittedBytes=(profile.residentOmittedBytes||0)+b.size;
          }
          continue;
        }
        for(const [start,end] of ranges(reads)){
          spans.push([b.at+start,end-start]);
          uploads.push([b,start]);
        }
      }
      const writeRange=(handle,dstOff,src,srcOff,len)=>{
        const sub=(srcOff===0&&len===src.length)?src:src.subarray(srcOff,srcOff+len);
        if(len&3){
          const padded=new Uint8Array(Math.ceil(len/4)*4);
          padded.set(sub);
          gpu.queue.writeBuffer(handle,dstOff,padded);
        }else{
          gpu.queue.writeBuffer(handle,dstOff,sub);
        }
      };
      const upload=(i,data)=>{
        const [b,start]=uploads[i];
        const len=data.length;
        if(len>=SHADOW_MIN&&b.at&&b.size>=SHADOW_MIN&&b.size<=SHADOW_MAX&&(start&3)===0&&start+len<=b.size){
          if(b._shadowBypass>0){
            b._shadowBypass--;
            writeRange(b.handle,start,data,0,len);
            b._uploadGen=(b._uploadGen||0)+1;
            if(profile)profile.shadowDirtyBytes=(profile.shadowDirtyBytes||0)+len;
            return;
          }
          const sh=this._ensureShadow(b),shU32=b._shadowU32,pages=b._shadowPages;
          const dataU32=(data.byteOffset&3)===0?new Uint32Array(data.buffer,data.byteOffset,len>>>2):null;
          const p0=start>>>12,p1=(start+len-1)>>>12;
          let runStart=-1,runEnd=-1,dirtyBytes=0,skippedBytes=0;
          const commitRun=(r0,r1)=>{
            writeRange(b.handle,r0,data,r0-start,r1-r0);
            sh.set(data.subarray(r0-start,r1-start),r0);
            const rp0=r0>>>12,rp1=(r1-1)>>>12;
            for(let rp=rp0;rp<=rp1;rp++){
              const ps=rp<<12,pe=Math.min(b.size,(rp+1)<<12);
              if(r0<=ps&&r1>=pe)pages[rp]=1;
            }
          };
          for(let p=p0;p<=p1;p++){
            const c0=Math.max(start,p<<12),c1=Math.min(start+len,(p+1)<<12);
            const clen=c1-c0,d0=c0-start;
            let same=false;
            if(pages[p]){
              same=true;
              if(dataU32&&((d0|clen)&3)===0){
                let si=c0>>>2,di=d0>>>2;
                const end=di+(clen>>>2);
                const end4=end-3;
                while(di<end4){
                  if((shU32[si]^dataU32[di])|(shU32[si+1]^dataU32[di+1])|
                     (shU32[si+2]^dataU32[di+2])|(shU32[si+3]^dataU32[di+3])){same=false;break;}
                  si+=4;di+=4;
                }
                if(same){
                  while(di<end){
                    if(shU32[si]!==dataU32[di]){same=false;break;}
                    si++;di++;
                  }
                }
              }else{
                for(let j=0;j<clen;j++){
                  if(sh[c0+j]!==data[d0+j]){same=false;break;}
                }
              }
            }
            if(same){
              skippedBytes+=clen;
              if(runStart>=0){commitRun(runStart,runEnd);runStart=-1;}
            }else{
              dirtyBytes+=clen;
              if(runStart<0){runStart=c0;runEnd=c1;}
              else if(c0===runEnd)runEnd=c1;
              else{commitRun(runStart,runEnd);runStart=c0;runEnd=c1;}
            }
          }
          if(runStart>=0)commitRun(runStart,runEnd);
          if(dirtyBytes>0)b._uploadGen=(b._uploadGen||0)+1;
          if(dirtyBytes*10>len*6){
            b._shadowHotDirty=(b._shadowHotDirty||0)+1;
            if(b._shadowHotDirty>=3){
              b._shadowHotDirty=0;
              b._shadowBypass=16;
              this._dropShadow(b);
            }
          }else{
            b._shadowHotDirty=0;
          }
          if(profile){
            profile.shadowSkippedBytes=(profile.shadowSkippedBytes||0)+skippedBytes;
            profile.shadowDirtyBytes=(profile.shadowDirtyBytes||0)+dirtyBytes;
          }
          return;
        }
        writeRange(b.handle,start,data,0,len);
        this._invalidateShadowRange(b,start,start+len);
      };
      if(spans.length){
        const before=timing?performance.now():0;
        const directShadowDone=this.memory.link?.readBatchShadowDirect&&
          await this.memory.link.readBatchShadowDirect(this.memory.id,spans,uploads,this,writeRange,upload,profile);
        if(timing&&directShadowDone){
          timing.shadowBatches=(timing.shadowBatches||0)+1;
          timing.shadowBatchMs=(timing.shadowBatchMs||0)+performance.now()-before;
        }
        if(!directShadowDone){
          if(this.memory.readBatch)await this.memory.readBatch(spans,upload);
          else for(let i=0;i<spans.length;i++)upload(i,await this.memory.read(...spans[i]));
        }
      }

      for(const [b,writes] of dirty){
        const merged=ranges(writes);
        for(const [ds,de] of merged)this._invalidateShadowRange(b,ds,de);
        const dispInfo=displayByBuf.get(b);
        const canResident=!!(dispInfo&&merged.length===1&&!restoreRows.has(b));
        if(canResident){
          const [start,end]=merged[0];
          b.gpuResident=true;
          b.gpuResidentSurface=dispInfo.surface;
          b.gpuResidentRange=[start,end];
          b.gpuResidentMeta??={offset:dispInfo.linear.offset,
            row:dispInfo.width*(dispInfo.texture.xr?4:dispInfo.texture.bpp),
            pitch:dispInfo.linear.pitch,height:dispInfo.height};
          if(profile)profile.residentWritebacksOmitted=(profile.residentWritebacksOmitted||0)+1;
          if(display.offscreen&&resident.has(dispInfo.texture?.handle)&&
             display.stageGpu(encoder,dispInfo.surface,dispInfo,stagedGpu,this.objects)){
            continue;
          }
          const size=Math.ceil((end-start)/4)*4;
          const to=pool?.take(size)??gpu.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
          encoder.copyBufferToBuffer(b.handle,start,to,0,size);
          asyncDisplay.push([b.at+start,to,end-start,dispInfo]);
          continue;
        }
        const hadUntouchedPadding=b.gpuResident&&b.gpuResidentPaddingUntouched&&b.gpuResidentMeta;
        b.gpuResident=false;
        b.gpuResidentPaddingUntouched=false;
        let restore=restoreRows.get(b);
        if(!restore&&hadUntouchedPadding&&collectPadding&&merged.length===1){
          const m=b.gpuResidentMeta;
          const [start,end]=merged[0];
          if(m.pitch>m.row&&m.height>1&&m.offset>=start&&m.offset+(m.height-1)*m.pitch+m.row<=end){
            restore=await collectPadding(this.memory,{buffer:b,offset:m.offset,row:m.row,pitch:m.pitch,height:m.height});
          }
        }
        for(const [start,end] of merged){
          const size=Math.ceil((end-start)/4)*4;
          const to=pool?.take(size)??gpu.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
          readbacks.push([b.at+start,to,end-start,restore]);
          encoder.copyBufferToBuffer(b.handle,start,to,0,size);
        }
      }
      const markLinearSyncs=()=>{
        for(const [t,b,lo,hi] of linearSyncs){
          // A pass that discarded its result also ended the texture's residency.
          if(!t.allocation||!resident.has(t.handle)||b.gpuResident||!b._shadow||hasDirtyOverlap(b,lo,hi)||!allShadowPagesValid(b,lo,hi))continue;
          t.allocation._linearSynced={buf:b,lo,hi,pitch:t.linear.pitch,width:t.width,height:t.height,gen:b._uploadGen||0};
        }
      };
      const prepared=profile?performance.now():0;
      const commands=prologue?[prologue.finish(),encoder.finish()]:[encoder.finish()];
      const canPipelineMicro=!!(!readbacks.length&&!dirty.size&&!wait&&this.memory.device?.gpuResident);
      if(!readbacks.length&&(asyncDisplay.length||stagedGpu.size||canPipelineMicro)){
        // Pipelined GPU-resident display or GPU-private micro-pass submission:
        // submit immediately onto the FIFO WebGPU queue without blocking on an
        // IPC round-trip per micro-pass, keeping bounded backpressure.
        if(asyncDisplay.length&&display.inFlight?.size>=2){
          const before=timing?performance.now():0;
          await display.waitSlot();
          if(timing){
            timing.displaySlotWaits=(timing.displaySlotWaits||0)+1;
            timing.displaySlotMs=(timing.displaySlotMs||0)+performance.now()-before;
          }
        }
        if(canPipelineMicro){
          this._microInFlight=(this._microInFlight||0)+1;
          if(this._microInFlight>=8){
            this._microInFlight=0;
            if(this._prevMicroDone){
              const before=timing?performance.now():0;
              await this._prevMicroDone;
              if(timing){
                timing.microWaits=(timing.microWaits||0)+1;
                timing.microWaitMs=(timing.microWaitMs||0)+performance.now()-before;
              }
            }
            this._prevMicroDone=Promise.resolve(gpu.queue.onSubmittedWorkDone()).catch(()=>{});
          }
        }else{
          this._microInFlight=0;
        }
        gpu.queue.submit(commands);submitted=true;
        markLinearSyncs();
        if(scope){
          scope=false;
          gpu.popErrorScope().then(err=>{
            if(err)this.memory.device?.onAsyncError?.(Error('GPU validation '+err.message.slice(0,200)));
          });
        }
        const mapped=profile?performance.now():0;
        if(stagedGpu.size&&display===this.memory.device?.display)display.commitGpu(writesForDisplay,stagedGpu);
        for(const [address,to,n,info] of asyncDisplay){
          display.stageAsync(info.surface,info,to,address,n,null,pool);
        }
        asyncTransferred=true;
        // Defer recycling pooled uniforms/fb-copies on pipelined async submissions until
        // the GPU queue finishes reading them, batching into one fence per frame/burst.
        const deferred=[];
        let keep=0;
        for(let i=0;i<scratch.length;i++){
          const b=scratch[i];
          if(b._poolU||b._poolFb||b._poolSample||b._poolS)deferred.push(b);
          else scratch[keep++]=b;
        }
        scratch.length=keep;
        if(deferred.length)this.queueDeferredTransients(deferred);
        reusable=true;
        if(profile){
          const end=performance.now();
          profile.submissions++;
          profile.pipelinedSubmissions=(profile.pipelinedSubmissions||0)+1;
          if(canPipelineMicro)profile.pipelinedMicro=(profile.pipelinedMicro||0)+1;
          profile.commandMs+=end-start;
          profile.encodeMs+=encoded-start;
          profile.uploadMs+=prepared-encoded;
          profile.waitMs+=mapped-prepared;
          profile.writebackMs+=end-mapped;
        }
        for(const [event,value] of values)event.value=value;
        if(glass.size){
          if(this.memory.device&&!this.memory.device.liveGlass){
            this.memory.device.liveGlass=true;
            this.memory.device.onLiveGlass?.();
          }
          const programs=[...glass].join(', ');
          if(this.lastGlass!==programs)this.log('QuartzCore glass executed: '+programs);
          this.lastGlass=programs;
        }
        this.log('WebGPU completed '+ops.length+' Metal ops, '+dirty.size+' shared write'+(dirty.size===1?'':'s'));
        return signals;
      }
      this._microInFlight=0;
      // Submit inside the same validation scope so encoding, submission, and
      // readback mapping pipeline over a single GPU-process round trip.
      // Submitting an invalid GPUCommandBuffer is a WebGPU no-op, and the
      // error scope is checked before any guest write, display commit, or
      // event acknowledgement.
      gpu.queue.submit(commands);submitted=true;
      markLinearSyncs();
      const beforeWait=timing?performance.now():0;
      const validation=scope?(scope=false,gpu.popErrorScope()):Promise.resolve(null);
      const completion=readbacks.length?Promise.all(readbacks.map(([,to])=>Promise.resolve(to.mapAsync(GPUMapMode.READ)).catch(e=>e))):
        Promise.resolve(gpu.queue.onSubmittedWorkDone()).catch(e=>e);
      const [error,done]=await Promise.all([validation,completion]);
      if(timing){
        const ms=performance.now()-beforeWait;
        if(readbacks.length){
          timing.readbackWaits=(timing.readbackWaits||0)+1;
          timing.readbackWaitMs=(timing.readbackWaitMs||0)+ms;
        }else{
          timing.queueWaits=(timing.queueWaits||0)+1;
          timing.queueWaitMs=(timing.queueWaitMs||0)+ms;
        }
      }
      if(error){submitted=false;throw Error('GPU validation '+error.message.slice(0,200));}
      if(done instanceof Error)throw done;
      if(Array.isArray(done))for(const item of done)if(item instanceof Error)throw item;
      const mapped=profile?performance.now():0;
      const staged=new Map();
      for(const [address,to,n,restore] of readbacks){
        const data=new Uint8Array(to.getMappedRange(),0,n);
        restore?.(data);
        await this.memory.write(address,data);
        display?.stage(writesForDisplay,address,data,staged);
        to.unmap();
      }
      if(display===this.memory.device?.display){
        if(stagedGpu.size)display.commitGpu(writesForDisplay,stagedGpu);
        else display?.commit(writesForDisplay,staged);
        for(const [address,to,n,info] of asyncDisplay){
          display.stageAsync(info.surface,info,to,address,n,null,pool);
        }
        asyncTransferred=true;
      }
      reusable=true;
      if(profile){
        // Count only completed submissions. The wait includes validation,
        // queueing and mapping. Reads include upload and readback setup.
        const end=performance.now();
        profile.submissions++;
        profile.commandMs+=end-start;
        profile.encodeMs+=encoded-start;
        profile.uploadMs+=prepared-encoded;
        profile.waitMs+=mapped-prepared;
        profile.writebackMs+=end-mapped;
      }
      for(const [event,value] of values)event.value=value;
      if(wait){
        wait.signals=signals;
        throw wait;
      }
      // Count glass only once the submitted draws and shared readbacks finish.
      if(glass.size){
        if(this.memory.device&&!this.memory.device.liveGlass){
          this.memory.device.liveGlass=true;
          this.memory.device.onLiveGlass?.();
        }
        const programs=[...glass].join(', ');
        if(this.lastGlass!==programs)this.log('QuartzCore glass executed: '+programs);
        this.lastGlass=programs;
      }
      this.log('WebGPU completed '+ops.length+' Metal ops, '+dirty.size+' shared write'+(dirty.size===1?'':'s'));
      return signals;
    }catch(error){
      if(!(error instanceof MetalWait)){
        // A submission may contain several unsupported operations. Record
        // only its opcode inventory, never shared memory or shader contents.
        const tags=[...new Set(ops.map(pair=>pair[0]))].slice(0,64).join(',');
        if(this.lastRejected!==tags)this.log('Command types in failed submission '+tags);
        this.lastRejected=tags;
      }
      throw error;
    }finally{
      this._readSync=null;
      if(link)link.syncEpoch=0;
      // Without a submission, every reused texture is as stale as before.
      for(const [a,levels] of this._stale){
        if(!submitted)a.stale=levels;
        else if(a.stale)this._stale.set(a,a.stale);
        else this._stale.delete(a);
      }
      if(scope)await gpu.popErrorScope();
      if(!asyncTransferred){
        for(const [,to] of asyncDisplay)to.destroy();
        for(const entry of stagedGpu.values())display?.releaseGpuTex(entry.slot);
      }
      for(const [,to] of readbacks){
        if(reusable&&pool)pool.release(to);
        else to.destroy();
      }
      for(const buffer of scratch){
        if(reusable&&(buffer._poolU||buffer._poolFb||buffer._poolSample||buffer._poolS))this.releaseTransient(buffer);
        else buffer.destroy();
      }
    }
  }
}
