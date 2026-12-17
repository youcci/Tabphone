import {Render,transferTexture,copyTexture} from './metal-render.mjs';
import {uploadLibrary,texture,pipeline,sampler} from './metal-pipeline.mjs';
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

export class MetalCommands{
  constructor(gpu,memory,log,compiler){
    Object.assign(this,{gpu,memory,log,compiler});
    this.objects=new Map();
    this.allocated=0;
  }
  remove(id){
    const object=this.objects.get(id);
    if(object){object.handle?.destroy();this.allocated-=object.size;this.objects.delete(id);}
  }
  close(){for(const id of this.objects.keys())this.remove(id);}
  async control(bytes,seq,cap){
    const v=view(bytes),op=u32(v,0),id=u64(v,16);
    check(bytes.length>=24&&bytes.length%8===0,'control length');
    check(Math.floor(id/2**40)===this.memory.id,'resource namespace');
    if(op===513){this.remove(id);return;}
    if(op===538){
      const event=this.objects.get(id);
      check(event?.kind==='event'&&event.shared&&bytes.length===32,'invalid shared event');
      const value=v.getBigUint64(24,true);
      if(value>event.value)event.value=value;
      return;
    }
    if(op===530||op===524||op===531)return uploadLibrary(this,op,id,bytes,seq);
    check(!this.objects.has(id)&&this.objects.size<2048,'invalid object');
    if(op===522)return sampler(this,id,v,seq);
    if(op===525)return pipeline(this,id,bytes,seq);
    if(op>=519&&op<=521)return texture(this,id,v,op);
    if(op===527||op===528){
      check(bytes.length===(op===528?32:24),'event size');
      this.objects.set(id,{kind:'event',shared:op===528,size:0,value:op===528?v.getBigUint64(24,true):0n});
      return;
    }
    if(op===529){this.objects.set(id,{kind:'fence',size:0});return;}
    if(op===515){
      const at=u64(v,32),length=u64(v,40);
      this.memory.validate(at,length);
      this.objects.set(id,{kind:'heap',size:0,at,length});return;
    }
    if(op===517||op===516||op===518){
      const size=u64(v,op===516?32:40);
      check(size>0&&size<=16<<20&&this.allocated+size<=64<<20,'buffer limit');
      let at=op===516?0:u64(v,32);
      if(op===518){
        const heap=this.objects.get(u64(v,24));
        check(heap?.kind==='heap'&&at+size<=heap.length,'heap range');
        at+=heap.at;
      }
      if(at)this.memory.validate(at,size);
      const usage=GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST|GPUBufferUsage.VERTEX|GPUBufferUsage.INDEX|GPUBufferUsage.UNIFORM;
      const handle=this.gpu.createBuffer({size:Math.ceil(size/4)*4,usage});
      this.objects.set(id,{kind:'buffer',handle,at,size});
      this.allocated+=size;return;
    }
    throw Error('unsupported resource '+op);
  }
  async execute(bytes){
    const gpu=this.gpu,ops=operations(bytes);
    const signals=new Map();
    let scratchBytes=0,transfers=0;
    const buffers=new Map(),dirty=new Map(),scratch=[],readbacks=[];
    const get=(id,offset,n,write=false)=>{
      const b=this.objects.get(id);
      check(b?.kind==='buffer'&&n>0&&offset+n<=b.size&&!(offset%4||n%4),'buffer range');
      if(b.at){
        const spans=write?dirty:buffers;
        if(!spans.has(b))spans.set(b,[]);
        spans.get(b).push([offset,offset+n]);
      }
      return b.handle;
    };
    const budget=count=>{
      transfers+=count;
      check(transfers<=16384,'linear transfer limit');
    };
    const encoder=gpu.createCommandEncoder({label:'Guest MTLCommandBuffer'});
    // A linear Metal texture aliases an MTLBuffer. Synchronize at encoder
    // boundaries in GPU order. Only shared, modified buffers are mapped back.
    const sync=(t,write)=>{
      if(!t.linear)return;
      const {id,offset,pitch}=t.linear;
      const row=t.width*t.bpp;
      const span=pitch*(t.height-1)+row;
      // The IOSurface row padding belongs to the guest, too.
      if(write&&pitch>row&&t.height>1)get(id,offset,span);
      const buffer=get(id,offset,span,write);
      const rows=pitch%256===0?t.height:1;
      budget(t.height/rows);
      for(let y=0;y<t.height;y+=rows){
        const src={buffer,offset:offset+y*pitch,bytesPerRow:rows>1?pitch:undefined};
        const dst={texture:t.handle,origin:[0,y,0]};
        if(write)encoder.copyTextureToBuffer(dst,src,[t.width,rows]);
        else encoder.copyBufferToTexture(src,dst,[t.width,rows]);
      }
    };
    let render,active=0,scope=true;
    gpu.pushErrorScope('validation');
    try{
      for(const [op,v] of ops){
        const q=i=>u64(v,i*8);
        if(op===5||op===6){
          const id=q(0),event=this.objects.get(id),value=v.getBigUint64(8,true);
          check(!active&&v.byteLength===16&&event?.kind==='event','event operation');
          const current=signals.get(id)??event.value;
          if(op===6)check(current>=value,'wait on a future Metal event');
          else if(value>current)signals.set(id,value);
          check(signals.size<=64,'event limit');
          continue;
        }
        if(op===3){check(!active&&!v.byteLength,'nested encoder');active=op;continue;}
        if(op===1){
          check(!active,'nested render');active=1;
          render=new Render(v,this,get,encoder,scratch,sync);continue;
        }
        if(op===4){
          check(active&&!v.byteLength,'encoder end');
          if(active===1)render.end();
          active=0;continue;
        }
        if(active===1){render.op(op,v);continue;}
        check(active===3,'unsupported encoder '+op);
        switch(op){
          case 12289:case 12290:case 12291:case 12292:
            transferTexture(op,v,this.objects,get,encoder,sync,budget);break;
          case 12293:case 12294:case 12295:
            copyTexture(op,v,this.objects,encoder,sync);break;
          case 12312:case 12313:
            // Fence ordering in this device is serialized with each submit.
            check(this.objects.get(q(0))?.kind==='fence','unknown fence');break;
          case 12288:{
            check(v.byteLength===40&&q(0)!==q(1),'buffer copy');
            encoder.copyBufferToBuffer(get(q(0),q(2),q(4)),q(2),get(q(1),q(3),q(4),true),q(3),q(4));
            break;
          }
          case 12297:{
            check(v.byteLength===32,'invalid fill');
            const buffer=get(q(0),q(1),q(2),true),value=v.getUint8(24);
            if(!value)encoder.clearBuffer(buffer,q(1),q(2));
            else{
              scratchBytes+=q(2);
              check(scratchBytes<=32<<20,'fill limit');
              const from=gpu.createBuffer({size:q(2),usage:GPUBufferUsage.COPY_SRC,mappedAtCreation:true});
              scratch.push(from);
              new Uint8Array(from.getMappedRange()).fill(value);from.unmap();
              encoder.copyBufferToBuffer(from,0,buffer,q(1),q(2));
            }
            break;
          }
          default:throw Error('unsupported blit '+op);
        }
      }
      check(!active,'unclosed encoder');
      for(const [b,reads] of buffers)for(const [start,end] of ranges(reads)){
        gpu.queue.writeBuffer(b.handle,start,await this.memory.read(b.at+start,end-start));
      }
      for(const [b,writes] of dirty)for(const [start,end] of ranges(writes)){
        const size=end-start;
        const to=gpu.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
        readbacks.push([b.at+start,to]);scratch.push(to);
        encoder.copyBufferToBuffer(b.handle,start,to,0,size);
      }
      gpu.queue.submit([encoder.finish()]);
      scope=false;
      const error=await gpu.popErrorScope();
      if(error)throw Error('GPU validation '+error.message.slice(0,120));
      await gpu.queue.onSubmittedWorkDone();
      for(const [address,to] of readbacks){
        await to.mapAsync(GPUMapMode.READ);
        await this.memory.write(address,new Uint8Array(to.getMappedRange()));
        to.unmap();
      }
      for(const [id,value] of signals)this.objects.get(id).value=value;
      this.log('WebGPU completed '+ops.length+' Metal ops, '+dirty.size+' shared write'+(dirty.size===1?'':'s'));
      return signals;
    }finally{
      if(scope)await gpu.popErrorScope();
      for(const buffer of scratch)buffer.destroy();
    }
  }
}
