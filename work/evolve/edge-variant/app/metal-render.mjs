import {visibilityBuffer,visibilityMode,visibilityQueries} from './metal-visibility.mjs';
import {mapBindings} from './metal-maps.mjs';
import {gpuView} from './metal-view.mjs';
import {siriBindings,snapshotSamples} from './metal-siri.mjs';
import {depthAttachment,drawPipeline} from './metal-state.mjs';
import {check,residency,u32,u64} from './metal-wire.mjs';

function subresource(t,mip,x=0,y=0,z=0,slice=0){
  check(t?.kind==='texture'&&t.samples===1&&!t.aspect&&mip<t.mips,'invalid texture level');
  check(slice<(t.slices??1),'texture slice');
  const layer=(t.baseSlice??0)+slice+z;
  return {image:{texture:t.handle,origin:[x,y,layer],mipLevel:(t.baseMip??0)+mip},
    width:Math.max(1,t.width>>mip)-x,height:Math.max(1,t.height>>mip)-y,
    depth:Math.max(1,t.depth>>mip)-z};
}

export function transferTexture(op,v,objects,get,encoder,sync,budget){
  const q=i=>u64(v,i*8),upload=op<=12290;
  check((op%2===1&&v.byteLength===104)||(op%2===0&&v.byteLength===112&&!q(13)),'image transfer descriptor');
  const texture=objects.get(q(upload?1:0));
  const bufferId=q(upload?0:1),offset=q(upload?2:10),bytesPerRow=q(upload?3:11),bytesPerImage=q(upload?4:12);
  const [x,y,z]=upload?[q(10),q(11),q(12)]:[q(4),q(5),q(6)];
  const w=q(upload?5:7),h=q(upload?6:8),d=q(upload?7:9);
  const {image,width,height,depth}=subresource(texture,q(upload?9:3),x,y,z,q(upload?8:2));
  check(w&&h&&d&&w<=width&&h<=height&&d<=depth,'image region');
  check(bytesPerRow>=w*texture.bpp&&bytesPerRow%texture.bpp===0&&offset%texture.bpp===0&&
    (d===1||bytesPerImage>=h*bytesPerRow&&bytesPerImage%texture.bpp===0),'image pitch');
  const span=(d-1)*bytesPerImage+(h-1)*bytesPerRow+w*texture.bpp;
  // R8 mip tails can have one or two bytes per row. WebGPU's image
  // offset follows texel alignment, but shared buffer writes are words.
  if(!upload&&span>w*h*d*texture.bpp)get(bufferId,offset,span,false,true);
  const buffer=get(bufferId,offset,span,!upload,true);
  if(!upload||w!==texture.width||h!==texture.height)sync(texture,false);
  // A Metal image may have a slice stride that isn't a whole number of
  // rows. Fall back to copying separate slices, or separate unaligned rows.
  const layer=image.origin[2];
  const rows=bytesPerRow%256?1:h;
  const slices=bytesPerRow%256||bytesPerImage%bytesPerRow?1:d;
  budget(h/rows*d/slices);
  for(let k=0;k<d;k+=slices)for(let i=0;i<h;i+=rows){
    const linear={buffer,offset:offset+k*bytesPerImage+i*bytesPerRow,
      bytesPerRow:rows>1||slices>1?bytesPerRow:undefined,rowsPerImage:slices>1?bytesPerImage/bytesPerRow:undefined};
    image.origin=[x,y+i,layer+k];
    if(upload)encoder.copyBufferToTexture(linear,image,[w,rows,slices]);
    else encoder.copyTextureToBuffer(image,linear,[w,rows,slices]);
  }
  if(upload)sync(texture,true);
}

// Preserve Metal's region and mip-range copies entirely on the GPU.
export function copyTexture(op,v,objects,encoder,sync){
  const q=i=>u64(v,i*8),a=objects.get(q(0)),b=objects.get(q(1));
  check(a?.kind==='texture'&&b?.kind==='texture'&&a!==b&&a.format===b.format&&a.packed===b.packed,'texture copy format');
  sync(a,false);
  const copy=(src,dst,w,h,d)=>{
    check(w&&h&&d&&w<=src.width&&h<=src.height&&w<=dst.width&&h<=dst.height&&
      d<=src.depth&&d<=dst.depth,'texture copy bounds');
    if(w!==b.width||h!==b.height)sync(b,false);
    encoder.copyTextureToTexture(src.image,dst.image,[w,h,d]);
  };
  if(op===12295){
    check(v.byteLength===64&&q(6)>0&&q(7)>0&&q(2)+q(6)<=a.slices&&q(4)+q(6)<=b.slices&&
      q(3)+q(7)<=a.mips&&q(5)+q(7)<=b.mips,'copy slices');
    for(let layer=0;layer<q(6);layer++)for(let i=0;i<q(7);i++){
      const src=subresource(a,q(3)+i,0,0,0,q(2)+layer);
      copy(src,subresource(b,q(5)+i,0,0,0,q(4)+layer),src.width,src.height,src.depth);
    }
  }else{
    check((op===12293?v.byteLength===120:v.byteLength===128&&!q(15)),'copy region');
    copy(subresource(a,q(3),q(4),q(5),q(6),q(2)),subresource(b,q(11),q(12),q(13),q(14),q(10)),q(7),q(8),q(9));
  }
  sync(b,true);
}

// A pass uses the selected level's dimensions for the scissor, viewport,
// attachment compatibility and framebuffer snapshots.
function attachmentLevel(t,level){
  check(t?.kind==='texture'&&level<t.mips&&!t.packed&&!t.aspect&&!t.volume,'attachment level');
  if(!level)return t;
  return {...t,width:Math.max(1,t.width>>level),height:Math.max(1,t.height>>level),
    baseMip:(t.baseMip??0)+level,mips:1};
}

function resolveTarget(t,resolve,level,slice){
  const r=attachmentLevel(resolve,level);
  check(t.samples===4&&r.samples===1&&r.format===t.format&&slice<r.slices&&
    r.width===t.width&&r.height===t.height,'resolve target');
  return slice?{...r,baseSlice:(r.baseSlice??0)+slice,slices:1}:r;
}

export class Render {
  constructor(v,cmd,get,encoder,scratch,sync,reserve){
    const count=u32(v,0),flags=u32(v,4);
    const base=152+88*count;
    check(count<=8&&v.byteLength===base+(flags&16?16:0)&&!(flags&~23)&&u32(v,8)<=1&&
      [0,1,4].includes(u32(v,20)),'render attachments '+count+' flags '+flags);
    if(flags&16)this.visibility=visibilityBuffer(v,cmd.objects,base);
    this.frontFace='cw';this.cullMode='none';this.stencilRef=0;
    this.depth=depthAttachment(v,cmd.objects);
    const target=count&&u64(v,152)?attachmentLevel(cmd.objects.get(u64(v,152)),u32(v,212)):this.depth?.texture;
    if(target&&flags&2)check(u32(v,12)===target.width&&u32(v,16)===target.height,'pass size');
    if(this.depth)check(target?.width===this.depth.texture.width&&target.height===this.depth.texture.height&&
      target.samples===this.depth.texture.samples,'depth dimensions');
    // Accepted shaders export color zero. Apply clear/store/resolve for
    // other, write-masked attachment slots in their own passes.
    const seen=new Set();
    this.colors=[];
    for(let i=0;i<count;i++){
      const p=152+88*i,id=u64(v,p);
      if(!id)continue;
      const level=u32(v,p+60),slice=u32(v,p+64);
      const t=i?attachmentLevel(cmd.objects.get(id),level):target;
      const load=u32(v,p+48),store=u32(v,p+52),resolveId=u64(v,p+8);
      const key=id+':'+level+':'+slice;
      check(!seen.has(key)&&load<=2&&store<=4&&
        [56,68,80,84].every(j=>!u32(v,p+j)),'attachment state '+i);
      seen.add(key);
      let resolve;
      if(resolveId){
        const mip=u32(v,p+72),layer=u32(v,p+76),rkey=resolveId+':'+mip+':'+layer;
        check(!seen.has(rkey),'duplicate resolve');
        resolve=resolveTarget(t,cmd.objects.get(resolveId),mip,layer);
        seen.add(rkey);
      }
      const clearValue=load===2?[16,24,32,40].map(j=>v.getFloat64(p+j,true)):[0,0,0,0];
      check(clearValue.every(Number.isFinite),'clear color');
      const color={view:gpuView(t,0,1,slice),loadOp:load===1?'load':'clear',clearValue};
      if(load===1)sync(t,false);
      this.colors[i]={color,t,store,resolve,slice};
      if(!i)this.color=color;
    }
    this.vertexTextures=new Map();this.vertex=new Map();this.fragment=new Map();this.textures=new Map();
    Object.assign(this,{cmd,target,get,encoder,scratch,sync,reserve});
    this.inputs=new Set();this.samplers=new Map();
    this.draws=[];
  }
  op(op,v){
    const q=i=>u64(v,i*8),obj=i=>this.cmd.objects.get(q(i));
    switch(op){
      case 4171:case 4172:case 4173:case 4174:
        residency(op,v,this.cmd.objects);break;
      case 4096:
        check(v.byteLength===8&&obj(0)?.kind==='pipeline','invalid pipeline');
        this.pipeline=obj(0);break;
      case 4097:case 4098:
        check(v.byteLength===24&&q(2)<31,'buffer binding');
        (op===4097?this.vertex:this.fragment).set(q(2),[q(0),q(1)]);break;
      case 4134:case 4135:{
        const table=op===4134?this.vertex:this.fragment;
        const pair=table.get(q(1));
        check(v.byteLength===16&&pair&&q(0)<this.cmd.objects.get(pair[0])?.size,'offset without buffer');
        table.set(q(1),[pair[0],q(0)]);
        break;
      }
      case 4099:
        check(v.byteLength===16&&q(1)<128,'texture binding');
        this.textures.set(q(1),obj(0));break;
      case 4163:
        check(q(0)+q(1)<=16&&v.byteLength===16+8*q(1),'sampler binding');
        for(let i=0;i<q(1);i++)this.samplers.set(q(0)+i,obj(2+i));
        break;
      case 4170:
        // The driver serializes nil viewMappings as count zero. An explicit
        // identity mapping is equivalent for a single viewport and layer.
        check((q(0)===0&&v.byteLength===8)||(q(0)===1&&v.byteLength===16&&!q(1)),
          'vertex amplification mapping');
        break;
      case 4168:case 4169:
        check(q(0)===1,'multiple viewports');
        this.op(op===4169?4100:4101,new DataView(v.buffer,v.byteOffset+8,v.byteLength-8));break;
      case 4100:
        check(v.byteLength===48,'viewport');
        this.viewport=Array.from({length:6},(_,i)=>v.getFloat64(i*8,true));
        check(this.viewport.every(Number.isFinite),'viewport bounds');break;
      case 4101:
        check(v.byteLength===32&&q(0)+q(2)<=this.target.width&&q(1)+q(3)<=this.target.height,'scissor');
        this.scissor=[q(0),q(1),q(2),q(3)];break;
      case 4143:
        check(v.byteLength===16,'blend color');
        this.blendColor=[0,4,8,12].map(i=>v.getFloat32(i,true));
        check(this.blendColor.every(Number.isFinite),'blend constant');break;
      case 4150:
        check(v.byteLength===8&&(!q(0)||obj(0)?.kind==='depthStencil'),'depth stencil state');
        this.ds=q(0)?obj(0):null;break;
      case 4147:
        check(v.byteLength===8&&u32(v,0)===u32(v,4),'stencil reference');
        this.stencilRef=u32(v,0);break;
      case 4144:{
        check(v.byteLength===16&&!u32(v,12),'depth bias');
        const [depthBias,depthBiasSlopeScale,depthBiasClamp]=[0,4,8].map(i=>v.getFloat32(i,true));
        check(Number.isInteger(depthBias)&&Math.abs(depthBias)<2**31&&Number.isFinite(depthBiasSlopeScale)&&
          Number.isFinite(depthBiasClamp),'depth bias range');
        this.bias={depthBias,depthBiasSlopeScale,depthBiasClamp};break;
      }
      case 4122:
        check(v.byteLength===8&&q(0)<3,'cull mode');
        this.cullMode=['none','front','back'][q(0)];break;
      case 4123:
        check(v.byteLength===8&&q(0)<2,'front face');
        this.frontFace=q(0)?'ccw':'cw';break;
      case 4124:check(v.byteLength===8&&!q(0),'wireframe');break;
      case 4125:
        check(v.byteLength===8&&q(0)<=1,'depth clip mode');
        check(!q(0)||this.cmd.gpu.features.has('depth-clip-control'),'depth clamp unavailable');
        this.unclippedDepth=!!q(0);break;
      case 4127:case 4128:{
        const key=op===4127?'depthStoreOp':'stencilStoreOp';
        check(v.byteLength===8&&q(0)<=1&&this.depth?.item[key],'aspect store action');
        this.depth.item[key]=q(0)?'store':'discard';break;
      }
      case 4151:{
        const entry=this.colors[q(4)];
        check(entry&&v.byteLength===48&&!q(2)&&!q(5),'resolve descriptor');
        entry.resolve=q(0)?resolveTarget(entry.t,obj(0),q(3),q(1)):undefined;
        break;
      }
      case 4132:
        this.visibilityOffset=visibilityMode(v,this.visibility);break;
      case 4130:
        check(v.byteLength===16&&this.colors[q(1)]&&q(0)<=3,'color store action');
        this.colors[q(1)].store=q(0);break;
      case 4155:case 4156:{
        check(q(0)+q(1)<=31&&v.byteLength===16+16*q(1),'buffer range binding');
        const table=op===4155?this.vertex:this.fragment;
        for(let i=0;i<q(1);i++)table.set(q(0)+i,[q(2+2*i),q(3+2*i)]);
        break;
      }
      case 4159:case 4160:
        check(q(0)+q(1)<=128&&v.byteLength===16+8*q(1),'texture range binding');
        for(let i=0;i<q(1);i++)(op===4159?this.vertexTextures:this.textures).set(q(0)+i,obj(2+i));
        break;
      case 4120:case 4121:check(obj(0)?.kind==='fence','render fence');break;
      case 4102:case 4104:case 4105:
        check(v.byteLength===(op===4102?24:op===4104?32:40)&&q(0)<=4,'primitive draw');
        this.draw(q(1),q(2),op===4102?1:q(3),op===4105?q(4):0,undefined,q(0));break;
      case 4103:case 4107:case 4108:{
        check(v.byteLength===(op===4103?40:op===4107?48:64)&&q(0)<=4&&q(2)<=1,'indexed primitive draw');
        const size=q(1)*(q(2)?4:2),offset=q(4);
        const first=offset-offset%4,last=Math.ceil((offset+size)/4)*4;
        const buffer=this.get(q(3),first,last-first);
        const base=op===4108?Number(v.getBigInt64(48,true)):0;
        check(base>=-2147483648&&base<=2147483647,'base vertex');
        this.draw(0,q(1),op===4103?1:q(5),op===4108?q(7):0,
          {buffer,offset,size,base,format:q(2)?'uint32':'uint16'},q(0));
        break;
      }
      default:throw Error('unsupported render op '+op);
    }
  }
  draw(start,count,instances,firstInstance,index,primitive=3){
    check(count>0&&instances>0&&count*instances<=262144&&start+count<=0xffffffff&&
      firstInstance+instances<=0xffffffff&&this.draws.length<128,'draw limit');
    const pipe=this.pipeline,source=this.textures.get(3),distance=this.textures.get(4);
    check(this.color&&pipe&&pipe.format===this.target.format&&pipe.samples===this.target.samples,'target format');
    const pipeline=drawPipeline(this,primitive,index);
    if(!pipe.maps&&!pipe.siri&&!pipe.fixed&&!pipe.luma)check(source?.kind==='texture'&&distance?.kind==='texture'&&
      source.glass&&distance.glass&&distance!==this.target&&source!==this.target,'glass inputs');
    if(!pipe.maps&&!pipe.siri&&!pipe.fixed&&!pipe.luma)for(const input of [source,distance]){
      if(!this.inputs.has(input))this.sync(input,false);
      this.inputs.add(input);
    }
    const gpu=this.cmd.gpu;
    const size=pipe.maps===78?0:pipe.maps===76?736:pipe.maps===74?64:pipe.siri?512:464;
    this.reserve(size);
    const uniforms=size&&gpu.createBuffer({size,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    if(size)this.scratch.push(uniforms);
    // Snapshot the Metal slots in the same command encoder, after any
    // preceding blits. The guest owns the matrices and material parameters.
    const copy=(table,slot,to,n)=>{
      const binding=table.get(slot);check(binding,'missing uniform '+slot);
      const [id,at]=binding;
      this.encoder.copyBufferToBuffer(this.get(id,at,n),at,uniforms,to,n);
    };
    if(!pipe.siri&&!pipe.maps)copy(this.vertex,2,368,64);
    const entries=size?[{binding:0,resource:{buffer:uniforms}}]:[];
    if(pipe.maps){
      mapBindings(this,pipe,entries,copy);
    }else if(pipe.siri){
      siriBindings(this,pipe.siri,entries,copy);
    }else if(pipe.luma){
      const t=this.target;
      check(source?.kind==='texture'&&!source.volume&&source.slices===1&&source.samples===1&&source!==t&&source.mips===1&&
        (source.glass||['r8unorm','r16float'].includes(source.format)),'luma lookup table');
      if(!this.inputs.has(source))this.sync(source,false);
      this.inputs.add(source);
      if(!this.prior){
        this.reserve(t.width*t.height*t.bpp);
        this.prior=gpu.createTexture({size:[t.width,t.height],format:t.format,
          usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
        this.scratch.push(this.prior);
      }
      copy(this.vertex,3,432,16);
      copy(this.fragment,1,0,8);
      this.cmd.sampler??=gpu.createSampler({minFilter:'linear',magFilter:'linear'});
      entries.push({binding:1,resource:gpuView(source)},
        {binding:2,resource:this.cmd.sampler},{binding:3,resource:this.prior.createView()});
    }else if(pipe.fixed){
      if(pipe.uvMatrix)copy(this.vertex,3,432,16);
      if(pipe.fixedBytes)copy(this.fragment,1,16,pipe.fixedBytes);
      if(pipe.lodBias)copy(this.fragment,2,0,4);
      if(pipe.sampled){
        const sampler=this.samplers.get(0);
        check(sampler?.kind==='sampler'&&sampler.normalized&&source?.kind==='texture'&&!source.packed&&!source.volume&&source.slices===1&&source.samples===1&&source!==this.target,'sampled color inputs');
        if(!this.inputs.has(source))this.sync(source,false);
        this.inputs.add(source);
        entries.push({binding:1,resource:gpuView(source)},{binding:2,resource:sampler.state});
      }
    }else{
      copy(this.fragment,1,0,320);copy(this.fragment,9,320,28);copy(this.fragment,6,352,4);
      copy(this.vertex,3,432,32);
      this.cmd.sampler??=gpu.createSampler({minFilter:'linear',magFilter:'linear'});
      entries.push({binding:1,resource:gpuView(source)},
        {binding:2,resource:gpuView(distance)},{binding:3,resource:this.cmd.sampler});
    }
    const bind=gpu.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries});
    const vertices=pipe.bindings.map((slot,i)=>{
      const pair=this.vertex.get(slot);check(pair,'missing vertex stream');
      const [id,offset]=pair;
      // The indices can come from an earlier GPU blit. Bind the available
      // vertex range without walking the index stream on the CPU.
      const size=index?this.cmd.objects.get(id)?.size-offset:(start+count)*pipe.buffers[i].arrayStride;
      return [this.get(id,offset,size),offset];
    });
    this.draws.push({pipe,pipeline,offset:this.visibilityOffset,stencilRef:this.stencilRef,blendColor:this.blendColor,bind,vertices,scissor:this.scissor,viewport:this.viewport,count,start,instances,firstInstance,index});
  }
  end(){
    // An attachmentless, draw-free Metal encoder is an ordering point.
    // WebGPU disallows an empty pass. The command encoder already orders
    // all prior writes before subsequent reads, including fence operations.
    for(const entry of this.colors){
      if(!entry)continue;
      const {t,resolve,color,store}=entry;
      check(store<=3,'unset color store');
      color.storeOp=store&1?'store':'discard';
      if(store&2){
        check(resolve,'missing resolve attachment');
        color.resolveTarget=gpuView(resolve,0,1);
      }
      if(color!==this.color&&(store&2||store===1&&color.loadOp==='clear')){
        this.encoder.beginRenderPass({colorAttachments:[color]}).end();
        if(store&1)this.sync(t,true);
        if(store&2)this.sync(resolve,true);
      }
    }
    if(!this.color&&!this.depth)return;
    const queries=visibilityQueries(this);
    const begin=attachment=>this.encoder.beginRenderPass({colorAttachments:attachment?[attachment]:[],
      depthStencilAttachment:this.depth?.item,occlusionQuerySet:queries?.set});
    check(!this.prior||!this.depth,'framebuffer fetch with depth');
    let pass=begin(this.prior?{...this.color,storeOp:'store'}:this.color);
    let copies=0;
    const bind=d=>{
      if(d.offset!==undefined)queries.begin(pass);
      pass.setPipeline(d.pipeline);pass.setBindGroup(0,d.bind);
      if(this.depth?.item.stencilLoadOp)pass.setStencilReference(d.stencilRef);
      d.vertices.forEach(([buffer,offset],i)=>pass.setVertexBuffer(i,buffer,offset));
      if(d.blendColor)pass.setBlendConstant(d.blendColor);
      if(d.viewport)pass.setViewport(...d.viewport);
      if(d.scissor)pass.setScissorRect(...d.scissor);
      if(d.index)pass.setIndexBuffer(d.index.buffer,d.index.format,d.index.offset,d.index.size);
    };
    for(const d of this.draws){
      if(d.pipe.siri===70){
        pass.end();
        snapshotSamples(this);
        pass=begin({...this.color,loadOp:'load',storeOp:'store'});
      }
      if(d.pipe.luma){
        // A draw may contain overlapping triangles. Capture before each
        // primitive so later triangles can read the previous result.
        const {width,height,handle}=this.target;
        check(d.instances===1&&d.count%3===0&&(copies+=d.count/3)<=32,'framebuffer fetch limit');
        for(let i=0;i<d.count;i+=3){
          pass.end();
          this.encoder.copyTextureToTexture({texture:handle,mipLevel:this.target.baseMip||0,origin:[0,0,(this.target.baseSlice||0)+this.colors[0].slice]},{texture:this.prior},[width,height]);
          pass=begin({...this.color,loadOp:'load',storeOp:'store'});
          bind(d);
          if(d.index)pass.drawIndexed(3,1,i,d.index.base,d.firstInstance);
          else pass.draw(3,1,d.start+i,d.firstInstance);
          if(d.offset!==undefined)pass.endOcclusionQuery();
        }
      }else{
        bind(d);
        if(d.index)pass.drawIndexed(d.count,d.instances,0,d.index.base,d.firstInstance);
        else pass.draw(d.count,d.instances,d.start,d.firstInstance);
        if(d.offset!==undefined)pass.endOcclusionQuery();
      }
    }
    pass.end();
    queries?.resolve();
    if(this.color?.storeOp==='store')this.sync(this.target,true);
    if(this.color?.resolveTarget)this.sync(this.colors[0].resolve,true);
  }
}
