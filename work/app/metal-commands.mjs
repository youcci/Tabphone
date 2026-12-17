import {syncXR} from './metal-xr.mjs';
import {generateMips} from './metal-mips.mjs';
import {depthState} from './metal-state.mjs';
import {Compute,computePipeline} from './metal-compute.mjs';
import {Render,transferTexture,copyTexture} from './metal-render.mjs';
import {uploadLibrary,texture,pipeline,sampler,heapTextureSize} from './metal-pipeline.mjs';
import {check,operations,view,u32,u64} from './metal-wire.mjs';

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
    this.memory.device?.display?.release(object);
    object.handle?.destroy();
    object.placement?.heap.placements.delete(object.placement);
    this.allocated-=object.size;
  }
  close(){for(const id of this.objects.keys())this.remove(id);}
  async control(bytes,seq,cap){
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
      check(size>0&&size<=32<<20&&this.allocated+size<=this.capacity,'buffer limit '+size);
      let at=op===516?0:u64(v,32);
      let placement;
      if(op===518){
        placement=this.place(u64(v,24),at,size);
        const {heap}=placement;
        at=heap.shared?heap.at+at:0;
      }
      if(at)this.memory.validate(at,size);
      const usage=GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST|GPUBufferUsage.VERTEX|GPUBufferUsage.INDEX|GPUBufferUsage.UNIFORM;
      const handle=this.gpu.createBuffer({size:Math.ceil(size/4)*4,usage});
      placement?.heap.placements.add(placement);
      this.objects.set(id,{kind:'buffer',handle,at,size,placement});
      this.allocated+=size;return;
    }
    throw Error('unsupported resource '+op);
  }
  async execute(bytes){
    const profile=this.memory.device?.profile;
    const pool=this.memory.device?.readbacks;
    let reusable=false;
    const start=profile?performance.now():0;
    const gpu=this.gpu,ops=operations(bytes);
    const signals=new Map(),values=new Map(),glass=new Set();
    let scratchBytes=0,transfers=0;
    const buffers=new Map(),dirty=new Map(),scratch=[],readbacks=[];
    const get=(id,offset,n,write=false,texels=false)=>{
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
      const start=b.at+offset;
      for(const [object,writes] of dirty)for(const [lo,hi] of writes)
        check(object.at+lo>=start+span||object.at+hi<=start,'ASTC upload after an overlapping GPU write');
      const bytesPerRow=Math.ceil(w/64)*256,size=bytesPerRow*h;
      reserve(size);
      const source=await this.memory.read(start,span);
      const before=performance.now();
      const pixels=this.memory.device.astcDecoder(source,w,h,pitch,block);
      check(pixels.length===size,'ASTC pixel size');
      const buffer=gpu.createBuffer({size,usage:GPUBufferUsage.COPY_SRC,mappedAtCreation:true});
      scratch.push(buffer);
      new Uint8Array(buffer.getMappedRange()).set(pixels);
      buffer.unmap();
      encoder.copyBufferToTexture({buffer,bytesPerRow},image,[w,h,1]);
      if(profile){
        profile.astcUploads=(profile.astcUploads||0)+1;
        profile.astcMs=(profile.astcMs||0)+performance.now()-before;
      }
      if(!this.usedAstcDecoder){
        this.usedAstcDecoder=true;
        this.log('WASM decoded ASTC '+block+'x'+block+' upload '+w+'x'+h);
      }
    };
    // A linear Metal texture aliases an MTLBuffer. Synchronize at encoder
    // boundaries in GPU order. Only shared, modified buffers are mapped back.
    const display=this.memory.device?.display;
    const writesForDisplay=new Map();
    const collectPadding=this.memory.device?.collectPadding;
    const candidates=new Map();
    const sync=(t,write)=>{
      if(!t.linear)return;
      if(display&&write&&t.linear.surface){
        const buffer=this.objects.get(t.linear.id);
        writesForDisplay.set(t.linear.surface,{buffer,linear:t.linear,
          allocation:t.allocation,width:t.width,height:t.height});
      }
      const {id,offset,pitch}=t.linear;
      const row=t.width*(t.xr?4:t.bpp);
      const span=pitch*(t.height-1)+row;
      // Only a complete, single-plane write can skip the upload. Defer
      // that decision until every other use in the command is known.
      const owner=this.objects.get(id);
      const isolated=!!(collectPadding&&write&&owner?.at&&t.linear.surface&&
        !t.linear.stride&&row>=1024&&t.height>1&&pitch>=row&&
        !((offset|span|row|pitch)&3)&&(pitch-row)*(t.height-1)<=4<<20);
      if(isolated)candidates.set(owner,{buffer:owner,offset,row,pitch,height:t.height,span,id});
      if(t.xr)return syncXR(this,t,write,get,encoder,scratch,reserve,isolated);
      // The IOSurface row padding belongs to the guest, too.
      if(!isolated&&write&&pitch>row&&t.height>1)get(id,offset,span,false,true);
      const buffer=get(id,offset,span,write,true);
      const rows=pitch%256===0?t.height:1;
      budget(t.height/rows);
      for(let y=0;y<t.height;y+=rows){
        const src={buffer,offset:offset+y*pitch,bytesPerRow:rows>1?pitch:undefined};
        const dst={texture:t.handle,origin:[0,y,0]};
        if(write)encoder.copyTextureToBuffer(dst,src,[t.width,rows]);
        else encoder.copyBufferToTexture(src,dst,[t.width,rows]);
      }
    };
    let render,compute,wait,active=0,scope=true;
    gpu.pushErrorScope('validation');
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
        if(op===4){
          check(active&&!v.byteLength,'encoder end');
          if(active===1){
            render.end();
            for(const {pipe} of render.draws)if(pipe.glassProgram)glass.add(pipe.glassProgram);
          }
          active=0;continue;
        }
        if(active===1){render.op(op,v);continue;}
        if(active===2){const pending=compute.op(op,v,dirty);if(pending)await pending;continue;}
        check(active===3,'unsupported encoder '+op);
        switch(op){
          case 12289:case 12290:case 12291:case 12292:{
            const pending=transferTexture(op,v,this.objects,get,encoder,sync,budget,expand);
            if(pending)await pending;
            break;
          }
          case 12293:case 12294:case 12295:
            copyTexture(op,v,this.objects,encoder,sync,snapshotBuffer);break;
          case 12301:
            check(v.byteLength===8,'mipmap descriptor');
            generateMips(this,encoder,this.objects.get(q(0)),budget,scratch,reserve);break;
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
      const encoded=profile?performance.now():0;
      const restoreRows=new Map();
      for(const [b,r] of candidates){
        const writes=dirty.get(b);
        if(buffers.has(b)||writes?.length!==1||writes[0][0]!==r.offset||writes[0][1]!==r.offset+r.span){
          get(r.id,r.offset,r.span,false,true);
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
      for(const [b,reads] of buffers)for(const [start,end] of ranges(reads)){
        spans.push([b.at+start,end-start]);
        uploads.push([b.handle,start]);
      }
      const upload=(i,data)=>{
        const [handle,start]=uploads[i];
        if(data.length%4){
          const padded=new Uint8Array(Math.ceil(data.length/4)*4);
          padded.set(data);gpu.queue.writeBuffer(handle,start,padded);
        }else gpu.queue.writeBuffer(handle,start,data);
      };
      if(spans.length&&this.memory.readBatch)await this.memory.readBatch(spans,upload);
      else for(let i=0;i<spans.length;i++)upload(i,await this.memory.read(...spans[i]));
      for(const [b,writes] of dirty)for(const [start,end] of ranges(writes)){
        const size=Math.ceil((end-start)/4)*4;
        const to=pool?.take(size)??gpu.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
        readbacks.push([b.at+start,to,end-start,restoreRows.get(b)]);
        encoder.copyBufferToBuffer(b.handle,start,to,0,size);
      }
      const prepared=profile?performance.now():0;
      const command=encoder.finish();
      // Validate before submission to avoid committing any part of an
      // invalid frame or acknowledging its event timeline.
      scope=false;
      const invalid=await gpu.popErrorScope();
      if(invalid)throw Error('Invalid Metal encoding '+invalid.message.slice(0,200));
      gpu.pushErrorScope('validation');scope=true;
      gpu.queue.submit([command]);
      scope=false;
      // Submission validation and mapping can proceed concurrently. Both
      // must succeed before any guest write or event acknowledgement.
      const validation=gpu.popErrorScope();
      const completion=readbacks.length?Promise.all(readbacks.map(([,to])=>to.mapAsync(GPUMapMode.READ))):
        gpu.queue.onSubmittedWorkDone();
      const [error]=await Promise.all([validation,completion]);
      if(error)throw Error('GPU validation '+error.message.slice(0,120));
      const mapped=profile?performance.now():0;
      const staged=new Map();
      for(const [address,to,n,restore] of readbacks){
        const data=new Uint8Array(to.getMappedRange(),0,n);
        restore?.(data);
        await this.memory.write(address,data);
        display?.stage(writesForDisplay,address,data,staged);
        to.unmap();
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
      if(display===this.memory.device?.display)display?.commit(writesForDisplay,staged);
      for(const [event,value] of values)event.value=value;
      if(wait){
        wait.signals=signals;
        throw wait;
      }
      // Count glass only once the submitted draws and shared readbacks finish.
      if(glass.size){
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
      if(scope)await gpu.popErrorScope();
      for(const [,to] of readbacks){
        if(reusable&&pool)pool.release(to);
        else to.destroy();
      }
      for(const buffer of scratch)buffer.destroy();
    }
  }
}
