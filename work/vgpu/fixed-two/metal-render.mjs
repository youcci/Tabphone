import {check,u32,u64} from './metal-wire.mjs';

function subresource(t,mip,x=0,y=0){
  check(t?.kind==='texture'&&mip<t.mips,'invalid texture level');
  return {image:{texture:t.handle,origin:[x,y,0],mipLevel:mip},
    width:Math.max(1,t.width>>mip)-x,height:Math.max(1,t.height>>mip)-y};
}

export function transferTexture(op,v,objects,get,encoder,sync,budget){
  const q=i=>u64(v,i*8),upload=op<=12290;
  check((op%2===1&&v.byteLength===104)||(op%2===0&&v.byteLength===112&&!q(13)),'image transfer descriptor');
  const texture=objects.get(q(upload?1:0));
  const bufferId=q(upload?0:1),offset=q(upload?2:10),bytesPerRow=q(upload?3:11),bytesPerImage=q(upload?4:12);
  const [x,y,z]=upload?[q(10),q(11),q(12)]:[q(4),q(5),q(6)];
  const w=q(upload?5:7),h=q(upload?6:8);
  const {image,width,height}=subresource(texture,q(upload?9:3),x,y);
  check(w&&h&&w<=width&&h<=height&&!z&&!q(upload?8:2)&&q(upload?7:9)===1,'image region');
  check(bytesPerRow>=w*texture.bpp&&bytesPerRow%4===0&&
    (!bytesPerImage||bytesPerImage>=h*bytesPerRow),'image pitch');
  const span=(h-1)*bytesPerRow+w*texture.bpp;
  if(!upload&&h>1&&bytesPerRow>w*texture.bpp)get(bufferId,offset,span);
  const buffer=get(bufferId,offset,span,!upload);
  if(!upload||w!==texture.width||h!==texture.height)sync(texture,false);
  const rows=bytesPerRow%256?1:h;
  budget(h/rows);
  for(let i=0;i<h;i+=rows){
    const linear={buffer,offset:offset+i*bytesPerRow,bytesPerRow:rows>1?bytesPerRow:undefined};
    image.origin=[x,y+i,0];
    if(upload)encoder.copyBufferToTexture(linear,image,[w,rows]);
    else encoder.copyTextureToBuffer(image,linear,[w,rows]);
  }
  if(upload)sync(texture,true);
}

// Preserve Metal's region and mip-range copies entirely on the GPU.
export function copyTexture(op,v,objects,encoder,sync){
  const q=i=>u64(v,i*8),a=objects.get(q(0)),b=objects.get(q(1));
  check(a?.kind==='texture'&&b?.kind==='texture'&&a!==b&&a.format===b.format,'texture copy format');
  sync(a,false);
  const copy=(src,dst,w,h)=>{
    check(w&&h&&w<=src.width&&h<=src.height&&w<=dst.width&&h<=dst.height,'texture copy bounds');
    if(w!==b.width||h!==b.height)sync(b,false);
    encoder.copyTextureToTexture(src.image,dst.image,[w,h]);
  };
  if(op===12295){
    check(v.byteLength===64&&!q(2)&&!q(4)&&q(6)===1&&q(7)>0&&q(7)<=a.mips,'copy slices');
    for(let i=0;i<q(7);i++){
      const src=subresource(a,q(3)+i);
      copy(src,subresource(b,q(5)+i),src.width,src.height);
    }
  }else{
    check((op===12293?v.byteLength===120:v.byteLength===128&&!q(15))&&
      !q(2)&&!q(6)&&q(9)===1&&!q(10)&&!q(14),'copy region');
    copy(subresource(a,q(3),q(4),q(5)),subresource(b,q(11),q(12),q(13)),q(7),q(8));
  }
  sync(b,true);
}

export class Render {
  constructor(v,cmd,get,encoder,scratch,sync){
    check(v.byteLength===240&&u32(v,0)===1&&!u32(v,4)&&u32(v,8)<=1&&
      !u64(v,24)&&!u64(v,88)&&!u64(v,160),'unsupported render attachments');
    const target=cmd.objects.get(u64(v,152));
    const load=u32(v,200),store=u32(v,204);
    check(target?.kind==='texture'&&load<=2&&store<=1&&[208,212,216,220].every(p=>!u32(v,p)),'attachment state');
    const clearValue=load===2?[168,176,184,192].map(p=>v.getFloat64(p,true)):[0,0,0,0];
    check(clearValue.every(Number.isFinite),'clear color');
    this.color={view:target.handle.createView({mipLevelCount:1}),loadOp:load===1?'load':'clear',storeOp:store?'store':'discard',clearValue};
    this.vertex=new Map();this.fragment=new Map();this.textures=new Map();
    Object.assign(this,{cmd,target,get,encoder,scratch,sync});
    this.inputs=new Set();this.samplers=new Map();
    if(load===1)sync(target,false);
    this.draws=[];
  }
  op(op,v){
    const q=i=>u64(v,i*8),obj=i=>this.cmd.objects.get(q(i));
    switch(op){
      case 4096:
        check(v.byteLength===8&&obj(0)?.kind==='pipeline','invalid pipeline');
        this.pipeline=obj(0);break;
      case 4097:case 4098:
        check(v.byteLength===24&&q(2)<31,'buffer binding');
        (op===4097?this.vertex:this.fragment).set(q(2),[q(0),q(1)]);break;
      case 4099:
        check(v.byteLength===16&&q(1)<128,'texture binding');
        this.textures.set(q(1),obj(0));break;
      case 4163:
        check(q(0)+q(1)<=16&&v.byteLength===16+8*q(1),'sampler binding');
        for(let i=0;i<q(1);i++)this.samplers.set(q(0)+i,obj(2+i));
        break;
      case 4100:
        check(v.byteLength===48,'viewport');
        this.viewport=Array.from({length:6},(_,i)=>v.getFloat64(i*8,true));
        check(this.viewport.every(Number.isFinite),'viewport bounds');break;
      case 4101:
        check(v.byteLength===32&&q(0)+q(2)<=this.target.width&&q(1)+q(3)<=this.target.height,'scissor');
        this.scissor=[q(0),q(1),q(2),q(3)];break;
      case 4120:case 4121:check(obj(0)?.kind==='fence','render fence');break;
      case 4102:case 4104:case 4105:
        check(v.byteLength===(op===4102?24:op===4104?32:40)&&q(0)===3,'triangle draw');
        this.draw(q(1),q(2),op===4102?1:q(3),op===4105?q(4):0);break;
      case 4103:case 4107:case 4108:{
        check(v.byteLength===(op===4103?40:op===4107?48:64)&&q(0)===3&&q(2)<=1,'indexed triangle draw');
        const size=q(1)*(q(2)?4:2),offset=q(4);
        const first=offset-offset%4,last=Math.ceil((offset+size)/4)*4;
        const buffer=this.get(q(3),first,last-first);
        const base=op===4108?Number(v.getBigInt64(48,true)):0;
        check(base>=-2147483648&&base<=2147483647,'base vertex');
        this.draw(0,q(1),op===4103?1:q(5),op===4108?q(7):0,
          {buffer,offset,size,base,format:q(2)?'uint32':'uint16'});
        break;
      }
      default:throw Error('unsupported render op '+op);
    }
  }
  draw(start,count,instances,firstInstance,index){
    check(count>0&&instances>0&&count*instances<=262144&&start+count<=0xffffffff&&
      firstInstance+instances<=0xffffffff&&this.draws.length<128,'draw limit');
    const pipe=this.pipeline,source=this.textures.get(3),distance=this.textures.get(4);
    check(pipe?.format===this.target.format,'target format');
    if(!pipe.fixed)check(source?.kind==='texture'&&distance?.kind==='texture'&&
      source.glass&&distance.glass&&distance!==this.target&&source!==this.target,'glass inputs');
    if(!pipe.fixed)for(const input of [source,distance]){
      if(!this.inputs.has(input))this.sync(input,false);
      this.inputs.add(input);
    }
    const gpu=this.cmd.gpu;
    const uniforms=gpu.createBuffer({size:464,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    this.scratch.push(uniforms);
    // Snapshot the Metal slots in the same command encoder, after any
    // preceding blits. The guest owns the matrices and material parameters.
    const copy=(table,slot,to,n)=>{
      const binding=table.get(slot);check(binding,'missing uniform '+slot);
      const [id,at]=binding;
      this.encoder.copyBufferToBuffer(this.get(id,at,n),at,uniforms,to,n);
    };
    copy(this.vertex,2,368,64);
    const entries=[{binding:0,resource:{buffer:uniforms}}];
    if(pipe.textured){
      const sampler=this.samplers.get(0);
      check(sampler?.kind==='sampler'&&source?.kind==='texture'&&source!==this.target,'sampled color inputs');
      if(!this.inputs.has(source))this.sync(source,false);
      this.inputs.add(source);
      copy(this.vertex,3,432,16);
      copy(this.fragment,2,0,4);
      entries.push({binding:1,resource:source.handle.createView()},{binding:2,resource:sampler.state});
    }else if(!pipe.fixed){
      copy(this.fragment,1,0,320);copy(this.fragment,9,320,28);copy(this.fragment,6,352,4);
      copy(this.vertex,3,432,32);
      this.cmd.sampler??=gpu.createSampler({minFilter:'linear',magFilter:'linear'});
      entries.push({binding:1,resource:source.handle.createView()},
        {binding:2,resource:distance.handle.createView()},{binding:3,resource:this.cmd.sampler});
    }
    const bind=gpu.createBindGroup({layout:pipe.pipeline.getBindGroupLayout(0),entries});
    const vertices=pipe.bindings.map((slot,i)=>{
      const pair=this.vertex.get(slot);check(pair,'missing vertex stream');
      const [id,offset]=pair;
      // The indices can come from an earlier GPU blit. Bind the available
      // vertex range without walking the index stream on the CPU.
      const size=index?this.cmd.objects.get(id)?.size-offset:(start+count)*pipe.buffers[i].arrayStride;
      return [this.get(id,offset,size),offset];
    });
    this.draws.push({pipe,bind,vertices,scissor:this.scissor,viewport:this.viewport,count,start,instances,firstInstance,index});
  }
  end(){
    const pass=this.encoder.beginRenderPass({colorAttachments:[this.color]});
    for(const d of this.draws){
      pass.setPipeline(d.pipe.pipeline);pass.setBindGroup(0,d.bind);
      d.vertices.forEach(([buffer,offset],i)=>pass.setVertexBuffer(i,buffer,offset));
      if(d.viewport)pass.setViewport(...d.viewport);
      if(d.scissor)pass.setScissorRect(...d.scissor);
      if(d.index){
        const {buffer,format,offset,size,base}=d.index;
        pass.setIndexBuffer(buffer,format,offset,size);
        pass.drawIndexed(d.count,d.instances,0,base,d.firstInstance);
      }else pass.draw(d.count,d.instances,d.start,d.firstInstance);
    }
    pass.end();
    if(this.color.storeOp==='store')this.sync(this.target,true);
  }
}
