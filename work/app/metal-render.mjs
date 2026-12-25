import {materialBindings} from './metal-material.mjs';
import {bindGenericRender} from './metal-generic-render.mjs';
import {brimBindings} from './metal-brim.mjs';
import {blurBindings} from './metal-blur.mjs';
import {visibilityBuffer,visibilityMode,visibilityQueries} from './metal-visibility.mjs';
import {mapBindings} from './metal-maps.mjs';
import {cachedDynamicBindGroup,defaultTextureView,gpuView,pipelineLayout0,replaceMip,sampledView} from './metal-view.mjs';
import {siriBindings,snapshotSamples} from './metal-siri.mjs';
import {bindSamplers,depthAttachment,drawPipeline,resolveDepthAttachment} from './metal-state.mjs';
import {check,residency,u32,u64} from './metal-wire.mjs';

// Immutable cached 1-element dynamic offset arrays for 256-byte aligned slab offsets.
const DYN_OFFSETS=[];

// A Metal color input sees earlier rasterized primitives, including earlier
// instances. Strip primitives share vertices. Advancing by their full width
// would skip every other triangle of a four-vertex quad.
export function fetchPlan(primitive,count,instances,cullMode,coverage=false){
  // QuartzCore's compact edge batches contain hundreds of scanline
  // segments and single-pixel coverage samples. They share the backdrop
  // at draw entry. Copying an entire display per point costs gigabytes.
  if(coverage&&primitive<=1){
    check(instances<=512,'framebuffer fetch limit');
    return {width:count,step:count,perInstance:1,total:instances};
  }
  const width=[1,2,2,3,3][primitive],step=primitive===2||primitive===4?1:width;
  const perInstance=1+Math.floor((count-width)/step);
  check(perInstance>0&&perInstance*instances<=512,'framebuffer fetch limit');
  // Restarting a strip on an odd triangle flips its winding.
  check(primitive!==4||perInstance===1||cullMode==='none','culled framebuffer strip');
  return {width,step,perInstance,total:perInstance*instances};
}

// Permit longer sequences of small scissored copies without allowing
// twice the full-screen traffic. Keep the existing per-draw bound above.
export function checkFetchBudget(draws,width,height){
  let copies=0,pixels=0;
  for(const d of draws){
    const multisampled=d.pipe?.siri===70||d.pipe?.vector?.prior;
    if(!d.snapshot&&!multisampled)continue;
    const n=multisampled?1:d.plan.total;
    copies+=n;
    pixels+=n*(multisampled?4:1)*(d.scissor?d.scissor[2]*d.scissor[3]:width*height);
  }
  check(copies<=1024&&pixels<=Math.max(512*width*height,2**29),'framebuffer fetch limit');
}

function subresource(t,mip,x=0,y=0,z=0,slice=0){
  check(t?.kind==='texture'&&!t.xr&&t.samples===1&&!t.aspect&&mip<t.mips,'invalid texture level');
  check(slice<(t.slices??1),'texture slice');
  const layer=(t.baseSlice??0)+slice+z;
  return {image:{texture:t.handle,origin:[x,y,layer],mipLevel:(t.baseMip??0)+mip},
    width:Math.max(1,t.width>>mip)-x,height:Math.max(1,t.height>>mip)-y,
    depth:Math.max(1,t.depth>>mip)-z};
}

export function transferTexture(op,v,objects,get,encoder,sync,budget,expand){
  const q=i=>u64(v,i*8),upload=op<=12290;
  check((op%2===1&&v.byteLength===104)||(op%2===0&&v.byteLength===112&&!q(13)),'image transfer descriptor');
  const texture=objects.get(q(upload?1:0));
  const bufferId=q(upload?0:1),offset=q(upload?2:10),bytesPerRow=q(upload?3:11),bytesPerImage=q(upload?4:12);
  const [x,y,z]=upload?[q(10),q(11),q(12)]:[q(4),q(5),q(6)];
  const w=q(upload?5:7),h=q(upload?6:8),d=q(upload?7:9);
  const {image,width,height,depth}=subresource(texture,q(upload?9:3),x,y,z,q(upload?8:2));
  check(w&&h&&d&&w<=width&&h<=height&&d<=depth,'image region');
  const block=texture.astc||1;
  check(!(x%block||y%block)&&(!(w%block)||w===width)&&(!(h%block)||h===height),'compressed block bounds');
  const columns=Math.ceil(w/block),lines=Math.ceil(h/block),rowBytes=columns*texture.bpp;
  check(bytesPerRow>=rowBytes&&bytesPerRow%texture.bpp===0&&offset%texture.bpp===0&&
    (d===1||bytesPerImage>=lines*bytesPerRow&&bytesPerImage%texture.bpp===0),'image pitch');
  const span=(d-1)*bytesPerImage+(lines-1)*bytesPerRow+rowBytes;
  if(texture.softwareAstc){
    check(upload&&d===1&&expand,'ASTC requires a 2D block upload');
    budget(1);
    return expand(objects.get(bufferId),offset,span,bytesPerRow,w,h,image,block);
  }
  // R8 mip tails can have one or two bytes per row. WebGPU's image
  // offset follows texel alignment, but shared buffer writes are words.
  if(!upload&&span>rowBytes*lines*d)get(bufferId,offset,span,false,true);
  const buffer=get(bufferId,offset,span,!upload,true);
  if(upload&&!x&&!y&&!z&&w===width&&h===height&&d===depth)replaceMip(texture,q(9));
  if(!upload||w!==texture.width||h!==texture.height)sync(texture,false);
  // A Metal image may have a slice stride that isn't a whole number of
  // rows. Fall back to copying separate slices, or separate unaligned rows.
  const layer=image.origin[2];
  const rows=bytesPerRow%256?1:lines;
  const slices=bytesPerRow%256||bytesPerImage%bytesPerRow?1:d;
  budget(lines/rows*d/slices);
  for(let k=0;k<d;k+=slices)for(let i=0;i<lines;i+=rows){
    const linear={buffer,offset:offset+k*bytesPerImage+i*bytesPerRow,
      bytesPerRow:rows>1||slices>1?bytesPerRow:undefined,rowsPerImage:slices>1?bytesPerImage/bytesPerRow:undefined};
    image.origin=[x,y+i*block,layer+k];
    const extent=[columns*block,rows*block,slices];
    if(upload)encoder.copyBufferToTexture(linear,image,extent);
    else encoder.copyTextureToBuffer(image,linear,extent);
  }
  if(upload)sync(texture,true);
}

// Preserve Metal's region and mip-range copies entirely on the GPU.
export function copyTexture(op,v,objects,encoder,sync,snapshotBuffer){
  const q=i=>u64(v,i*8),a=objects.get(q(0)),b=objects.get(q(1));
  check(a?.kind==='texture'&&b?.kind==='texture'&&a.format===b.format&&a.packed===b.packed&&
    a.astc===b.astc&&!!a.softwareAstc===!!b.softwareAstc,'texture copy format');
  if(a!==b)sync(a,false);
  const copy=(src,dst,w,h,d)=>{
    check(w&&h&&d&&w<=src.width&&h<=src.height&&w<=dst.width&&h<=dst.height&&
      d<=src.depth&&d<=dst.depth,'texture copy bounds');
    const [x,y]=dst.image.origin;
    if(a!==b&&!x&&!y&&w===dst.width&&h===dst.height&&d===dst.depth)replaceMip(b,dst.image.mipLevel-(b.baseMip??0));
    if(a!==b&&(w!==b.width||h!==b.height))sync(b,false);
    if(a.astc){
      const block=a.astc;
      for(const r of [src,dst]){
        const [x,y]=r.image.origin;
        check(!(x%block||y%block)&&(!(w%block)||w===r.width)&&(!(h%block)||h===r.height),'ASTC copy region');
      }
      if(!a.softwareAstc){w=Math.ceil(w/block)*block;h=Math.ceil(h/block)*block;}
    }
    // VectorKit emits identity blits when reusing an atlas allocation.
    // Validate the region, but never submit an overlapping WebGPU copy.
    if(a===b){
      if(src.image.mipLevel===dst.image.mipLevel&&src.image.origin.every((v,i)=>v===dst.image.origin[i]))return;
      check(op!==12295&&snapshotBuffer,'overlapping texture range');
      const block=a.softwareAstc?1:a.astc||1,bpp=a.softwareAstc?4:a.bpp;
      const bytesPerRow=Math.ceil(w/block*bpp/256)*256,rowsPerImage=h/block;
      const linear={buffer:snapshotBuffer(bytesPerRow*rowsPerImage*d),bytesPerRow,rowsPerImage};
      sync(a,false);
      encoder.copyTextureToBuffer(src.image,linear,[w,h,d]);
      encoder.copyBufferToTexture(linear,dst.image,[w,h,d]);
      sync(b,true);
      return;
    }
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
  if(a!==b)sync(b,true);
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
    if(target&&flags&2){
      const w=u32(v,12),h=u32(v,16);
      check(w&&h&&w<=target.width&&h<=target.height,'pass size');
      // Temporary textures can be reused for a smaller render area.
      if(w!==target.width||h!==target.height){
        this.viewport=[0,0,w,h,0,1];
        this.scissor=[0,0,w,h];
        this.extent=[w,h];
      }
    }
    if(this.depth)check(target?.width===this.depth.texture.width&&target.height===this.depth.texture.height&&
      target.samples===this.depth.texture.samples,'depth dimensions');
    // A draw can write one color slot. QuartzCore clears and populates
    // the auxiliary mask separately before using it as a color input.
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
      else if(t?.allocation)t.allocation._linearSynced=null;
      this.colors[i]={color,t,store,resolve,slice};
      if(!i)this.color=color;
    }
    this.vertexTextures=new Map();this.vertex=new Map();this.fragment=new Map();this.textures=new Map();
    Object.assign(this,{cmd,target,get,encoder,scratch,sync,reserve});
    this.inputs=new Set();this.samplers=new Map();this.vertexSamplers=new Map();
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
      case 4097:case 4098:{
        check(v.byteLength===24&&q(2)<31,'buffer binding');
        const table=op===4097?this.vertex:this.fragment,slot=q(2),cur=table.get(slot);
        if(cur){cur[0]=q(0);cur[1]=q(1);}else table.set(slot,[q(0),q(1)]);
        break;
      }
      case 4134:case 4135:{
        const table=op===4134?this.vertex:this.fragment;
        const pair=table.get(q(1));
        check(v.byteLength===16&&pair&&q(0)<this.cmd.objects.get(pair[0])?.size,'offset without buffer');
        pair[1]=q(0);
        break;
      }
      case 4099:
        check(v.byteLength===16&&q(1)<128,'texture binding');
        this.textures.set(q(1),obj(0));break;
      case 4162:case 4163:case 4165:case 4166:
        bindSamplers(this.cmd,v,op===4162||op===4165?this.vertexSamplers:this.samplers,op>=4165);
        break;
      case 4119:
        check(v.byteLength===24&&q(0)>0&&q(0)<=7&&q(1)>0&&q(1)<=3&&q(2)>0&&q(2)<=3,'render barrier');
        this.barrier=this.draws.length>0;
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
        this.scissor=[q(0),q(1),q(2),q(3)];
        if(this.extent)for(let i=0;i<2;i++)this.scissor[i+2]=Math.max(0,Math.min(q(i+2),this.extent[i]-q(i)));
        break;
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
        const maxStore=op===4127?3:1;
        check(v.byteLength===8&&q(0)<=maxStore&&this.depth?.item[key],'aspect store action');
        if(op===4127){
          this.depth.depthStore=q(0);
          this.depth.item[key]=q(0)?'store':'discard';
        }else{
          this.depth.item[key]=q(0)?'store':'discard';
        }
        break;
      }
      case 4129:case 4175:
        check(v.byteLength===8&&!q(0),'aspect store action options');break;
      case 4131:
        check(v.byteLength===16&&this.colors[q(1)]&&!q(0),'color store action options');break;
      case 4151:{
        const entry=this.colors[q(4)];
        check(entry&&v.byteLength===48&&!q(2)&&!q(5),'resolve descriptor');
        entry.resolve=q(0)?resolveTarget(entry.t,obj(0),q(3),q(1)):undefined;
        break;
      }
      case 4152:{
        check(this.depth&&v.byteLength===40&&!q(2)&&!u32(v,32)&&!u32(v,36),'depth resolve descriptor');
        if(q(0)){
          const r=obj(0),rLevel=q(3),rSlice=q(1),t=this.depth.texture;
          check(r?.kind==='texture'&&r.aspect&&r.format.startsWith('depth')&&
            t.samples===4&&r.samples===1&&rLevel<r.mips&&rSlice<(r.slices??1)&&
            Math.max(1,r.width>>rLevel)===t.width&&Math.max(1,r.height>>rLevel)===t.height,'depth resolve target');
          this.depth.depthResolve={target:r,level:rLevel,slice:rSlice,filter:this.depth.depthResolve?.filter??0};
        }else this.depth.depthResolve=null;
        break;
      }
      case 4132:
        this.visibilityOffset=visibilityMode(v,this.visibility);break;
      case 4130:
        check(v.byteLength===16&&this.colors[q(1)]&&q(0)<=3,'color store action');
        this.colors[q(1)].store=q(0);break;
      case 4155:case 4156:{
        check(q(0)+q(1)<=31&&v.byteLength===16+16*q(1),'buffer range binding');
        const table=op===4155?this.vertex:this.fragment,base=q(0),n=q(1);
        for(let i=0;i<n;i++){
          const slot=base+i,cur=table.get(slot);
          if(cur){cur[0]=q(2+2*i);cur[1]=q(3+2*i);}else table.set(slot,[q(2+2*i),q(3+2*i)]);
        }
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
      case 4106:{
        check(v.byteLength===24&&q(0)<=4&&q(2)%4===0,'indirect primitive draw');
        const indirect={buffer:this.get(q(1),q(2),16,false,true),offset:q(2)};
        this.draw(0,1,1,0,undefined,q(0),indirect);
        break;
      }
      case 4103:case 4107:case 4108:{
        check(v.byteLength===(op===4103?40:op===4107?48:64)&&q(0)<=4&&q(2)<=1,'indexed primitive draw');
        const size=q(1)*(q(2)?4:2),offset=q(4);
        // An odd number of uint16 indices can end exactly at the end of
        // the guest allocation. Only the backing upload needs word padding.
        check(offset%(q(2)?4:2)===0,'index alignment');
        const buffer=this.get(q(3),offset,size,false,true);
        const base=op===4108?Number(v.getBigInt64(48,true)):0;
        check(base>=-2147483648&&base<=2147483647,'base vertex');
        this.draw(0,q(1),op===4103?1:q(5),op===4108?q(7):0,
          {buffer,offset,size,base,format:q(2)?'uint32':'uint16'},q(0));
        break;
      }
      case 4109:{
        check(v.byteLength===48&&q(0)<=4&&q(1)<=1&&q(5)%4===0,'indirect indexed primitive draw');
        const align=q(1)?4:2,idxOff=q(3),idxObj=obj(2);
        check(idxObj?.kind==='buffer'&&idxOff%align===0&&idxOff<idxObj.size,'indirect index buffer');
        const idxSize=idxObj.size-idxOff;
        const idxBuf=this.get(q(2),idxOff,idxSize,false,true);
        const indirect={buffer:this.get(q(4),q(5),20,false,true),offset:q(5)};
        this.draw(0,1,1,0,{buffer:idxBuf,offset:idxOff,size:idxSize,base:0,format:q(1)?'uint32':'uint16'},q(0),indirect);
        break;
      }
      default:throw Error('unsupported render op '+op);
    }
  }
  draw(start,count,instances,firstInstance,index,primitive=3,indirect=null){
    // Closing a Scientific Calculator popover emits 192 small draws in a
    // single pass. Bound both the number of records and the total work,
    // retaining the original worst-case per-pass vertex budget.
    // A zoomed-out VectorKit pass batches hundreds of small draws.
    // Retain the per-draw and total vertex and memory budgets.
    const tile=!!this.pipeline?.maps;
    const verticesSoFar=(this.vertexCount??0)+count*instances;
    check(count>0&&instances>0&&count*instances<=262144&&start+count<=0xffffffff&&
      firstInstance+instances<=0xffffffff&&this.draws.length<(tile?2048:512)&&verticesSoFar<=128*262144,'draw limit');
    this.vertexCount=verticesSoFar;
    const pipe=this.pipeline,source=this.textures.get(3),distance=this.textures.get(4);
    if(pipe?.generic){
      const pipeline=drawPipeline(this,primitive,index);
      for(let i=0;i<pipe.targetSlots.length;i++){
        const slotIdx=pipe.targetSlots[i];
        if(slotIdx===null)continue;
        const dst=this.colors[slotIdx]?.t;
        const expected=pipe.descriptor.fragment?.targets?.[i]?.format;
        check(dst&&dst.format===expected&&dst.samples===pipe.samples,'generic target format '+slotIdx);
      }
      if(!pipe.targetSlots.length)check(this.depth&&this.depth.texture.samples===pipe.samples,'generic depth-only target');
      const {bind,vertices,genericFetches}=bindGenericRender(
        this,pipe,pipeline,start,count,instances,firstInstance,index,indirect);
      this.draws.push({
        pipe,pipeline,bind,vertices,genericFetches,barrier:this.barrier,
        offset:this.visibilityOffset,stencilRef:this.stencilRef,blendColor:this.blendColor,
        scissor:this.scissor,viewport:this.viewport,count,start,instances,firstInstance,index,indirect,
      });
      this.barrier=false;
      return;
    }
    const destination=this.colors[pipe?.slot||0]?.t;
    check(destination&&pipe&&pipe.format===destination.format&&pipe.samples===destination.samples,'target format');
    const pipeline=drawPipeline(this,primitive,index);
    const glass=!pipe.path&&!pipe.material&&!pipe.brim&&!pipe.blur&&!pipe.maps&&!pipe.siri&&!pipe.fixed&&!pipe.luma;
    if(glass)for(const input of pipe.analytic?[source]:[source,distance]){
      check(input?.kind==='texture'&&input.glass&&input.handle!==this.target.handle,'glass inputs');
      if(!this.inputs.has(input))this.sync(input,false);
      this.inputs.add(input);
    }
    const gpu=this.cmd.gpu;
    const size=pipe.vector?pipe.vector.size:pipe.colorBytes?464+16*Math.ceil(pipe.colorBytes/16):pipe.maps===78?0:pipe.maps===76?736:pipe.maps===74?64:pipe.siri||pipe.analytic?512:464;
    this.reserve(size);
    // Pack per-draw uniforms into persistent per-client 512 KiB slabs aligned to
    // minUniformBufferOffsetAlignment (256 B), keeping one stable GPUBuffer handle
    // across submissions so cachedDynamicBindGroup stays ~99% hot.
    let uniforms=null,uOff=0,range=size;
    if(size){
      const align=Math.max(256,gpu.limits?.minUniformBufferOffsetAlignment||256);
      const step=Math.ceil(size/align)*align;
      const SLAB=524288;
      if(step<=SLAB){
        let slab=this.scratch.uniformSlab;
        if(!slab||slab.offset+step>slab.capacity){
          const idx=this.scratch.uniformSlabIdx||0;
          this.scratch.uniformSlabIdx=idx+1;
          let buf;
          if(this.cmd.getRenderUniformSlab){
            const res=this.cmd.getRenderUniformSlab(idx,SLAB);
            buf=res.buffer;
            if(!res.persistent)this.scratch.push(buf);
          }else{
            buf=this.cmd.takeUniform?this.cmd.takeUniform(SLAB):gpu.createBuffer({size:SLAB,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
            this.scratch.push(buf);
          }
          slab=this.scratch.uniformSlab={buffer:buf,offset:0,capacity:SLAB};
        }
        uniforms=slab.buffer;
        uOff=slab.offset;
        slab.offset+=step;
        // One rounded size, so optional trailing colors don't split bind groups.
        if(pipe.dynLayout)range=step;
      }else{
        uniforms=this.cmd.takeUniform?this.cmd.takeUniform(size):gpu.createBuffer({size,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
        this.scratch.push(uniforms);
      }
    }
    // Snapshot the Metal slots in the same command encoder, after any
    // preceding blits. The guest owns the matrices and material parameters.
    const copy=(table,slot,to,n)=>{
      const binding=table.get(slot);check(binding,'missing uniform '+slot);
      const [id,at]=binding;
      // A standalone half uses two guest bytes. Its backing allocation is
      // padded on the GPU, so the copy can cover a whole word.
      const bytes=Math.ceil(n/4)*4;
      check(!(at%4),'unaligned uniform');
      this.encoder.copyBufferToBuffer(this.get(id,at,n,false,n!==bytes),at,uniforms,uOff+to,bytes);
    };
    if(!pipe.siri&&!pipe.maps)copy(this.vertex,2,368,64);
    const useDyn=!!(pipe.dynLayout&&size&&uniforms);
    const entries=size?[{binding:0,resource:{buffer:uniforms,offset:useDyn?0:uOff,size:range}}]:[];
    // A read from the inactive attachment can sample its stored contents
    // directly. Reading the current draw target needs a pre-draw snapshot.
    let snapshot;
    const fetch=(slot,binding)=>{
      const entry=this.colors[slot],t=entry?.t;
      check(t?.samples===1&&t.width===this.target.width&&t.height===this.target.height,'framebuffer attachment');
      if(slot!==(pipe.slot||0)){
        entries.push({binding,resource:gpuView(t,0,1,entry.slice)});
        return;
      }
      // Encoders in one command buffer execute in order. A later pass
      // can reuse a snapshot after the last draw that sampled it.
      const pool=this.scratch.framebufferCopies??=new Map();
      const key=t.format+'/'+t.width+'/'+t.height;
      if(!pool.has(key)){
        this.reserve(t.width*t.height*t.bpp);
        let copy;
        if(this.cmd.getRenderFbCopy){
          const res=this.cmd.getRenderFbCopy(t.format,t.width,t.height,t.bpp,this.scratch);
          copy=res.tex;
          if(!res.persistent)this.scratch.push(copy);
        }else{
          copy=this.cmd.takeFbCopy?this.cmd.takeFbCopy(t.format,t.width,t.height,t.bpp):gpu.createTexture({size:[t.width,t.height],format:t.format,
            usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
          this.scratch.push(copy);
        }
        pool.set(key,copy);
      }
      snapshot=pool.get(key);
      entries.push({binding,resource:defaultTextureView(snapshot)});
    };
    if(pipe.fetchColor||pipe.luma)fetch(0,3);
    if(pipe.readMask)fetch(1,8);
    if(pipe.path){
      check(!this.depth&&!this.visibility,'path visibility or depth');
    }else if(pipe.material){
      materialBindings(this,pipe.material,entries,copy);
    }else if(pipe.brim){
      brimBindings(this,pipe.brim,entries,copy);
    }else if(pipe.blur){
      blurBindings(this,pipe,entries,copy);
    }else if(pipe.maps){
      mapBindings(this,pipe,entries,copy);
    }else if(pipe.siri){
      siriBindings(this,pipe.siri,entries,copy);
    }else if(pipe.luma){
      const t=this.target;
      check(source?.kind==='texture'&&!source.volume&&source.slices===1&&source.samples===1&&source!==t&&source.mips===1&&
        (source.glass||['r8unorm','r16float'].includes(source.format)),'luma lookup table');
      if(!this.inputs.has(source))this.sync(source,false);
      this.inputs.add(source);
      copy(this.vertex,3,432,16);
      copy(this.fragment,1,0,8);
      this.cmd.sampler??=gpu.createSampler({minFilter:'linear',magFilter:'linear'});
      entries.push({binding:1,resource:sampledView(this,source)},
        {binding:2,resource:this.cmd.sampler});
    }else if(pipe.fixed){
      if(pipe.uvMatrix)copy(this.vertex,3,432,pipe.dualUV?32:16);
      if(pipe.fixedBytes)copy(this.fragment,1,16,pipe.fixedBytes);
      if(pipe.lodBias||pipe.secondBias)copy(this.fragment,2,0,pipe.secondBias?8:4);
      if(pipe.colorBytes)copy(this.fragment,4,464,pipe.colorBytes);
      if(pipe.gamma){
        const lut=this.fragment.get(7);
        check(lut&&!(lut[1]%4),'gamma tables');
        const size=131072;
        const pool=this.scratch.gammaTables??=new Map();
        const key=lut[0]+'/'+lut[1];
        let record=pool.get(key);
        if(!record){
          this.reserve(size);
          let buffer;
          if(this.cmd.getRenderGammaStorage){
            const gIdx=this.scratch.gammaIdx||0;
            this.scratch.gammaIdx=gIdx+1;
            const res=this.cmd.getRenderGammaStorage(gIdx,size);
            buffer=res.buffer;
            if(!res.persistent)this.scratch.push(buffer);
          }else{
            buffer=this.cmd.takeStorage?this.cmd.takeStorage(size):gpu.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.STORAGE});
            this.scratch.push(buffer);
          }
          record={buffer};
          pool.set(key,record);
        }
        // Refresh in GPU order after intervening writes. Draws in a single
        // render encoder read the same table at the same buffer offset.
        const {buffer}=record;
        if(record.pass!==this){
          this.encoder.copyBufferToBuffer(this.get(lut[0],lut[1],size),lut[1],buffer,0,size);
          record.pass=this;
        }
        entries.push({binding:9,resource:{buffer}});
      }
      if(pipe.noiseScale)copy(this.fragment,5,8,2);
      if(pipe.aux){
        const t=this.textures.get(4);
        check(t?.kind==='texture'&&!t.volume&&t.slices===1&&t.samples===1&&t.handle!==this.target.handle&&
          (t.glass||['r8unorm','r16float','rg8unorm','rg16float'].includes(t.format)),'aux texture');
        if(!this.inputs.has(t))this.sync(t,false);
        this.inputs.add(t);
        this.cmd.edgeSampler??=gpu.createSampler({minFilter:'linear',magFilter:'linear'});
        const sampler=this.samplers.get(1);
        check(!pipe.secondSampler||sampler?.normalized,'second sampler');
        entries.push({binding:6,resource:sampledView(this,t)},{binding:7,resource:pipe.secondSampler?sampler.state:this.cmd.edgeSampler});
      }
      if(pipe.noise){
        const t=this.textures.get(9);
        check(t?.kind==='texture'&&!t.volume&&t.slices===1&&t.samples===1&&t.handle!==this.target.handle&&
          (t.glass||['r8unorm','r16float'].includes(t.format)),'noise texture');
        if(!this.inputs.has(t))this.sync(t,false);
        this.inputs.add(t);
        this.cmd.noiseSampler??=gpu.createSampler({addressModeU:'repeat',addressModeV:'repeat'});
        entries.push({binding:4,resource:sampledView(this,t)},{binding:5,resource:this.cmd.noiseSampler});
      }
      if(pipe.sampled){
        const sampler=this.samplers.get(0);
        check(sampler?.kind==='sampler'&&sampler.normalized&&source?.kind==='texture'&&!source.packed&&!source.volume&&source.slices===1&&source.samples===1&&source!==this.target,'sampled color inputs');
        if(!this.inputs.has(source))this.sync(source,false);
        this.inputs.add(source);
        entries.push({binding:1,resource:sampledView(this,source)},{binding:2,resource:sampler.state});
      }
    }else{
      if(pipe.foreground){
        check(source.mips===1,'foreground source mip levels');
        copy(this.fragment,1,0,pipe.analytic?128:80);
      }else{
        copy(this.fragment,1,0,(pipe.halfGlass?240:320)+(pipe.analytic?48:0));
        copy(this.fragment,9,pipe.analytic?464:320,28);
      }
      copy(this.fragment,6,pipe.analytic?496:352,pipe.halfGlass?2:4);
      copy(this.vertex,3,432,pipe.analytic?16:32);
      // QuartzCore samples fractional blur LODs, but always reads the
      // distance field at level zero. Both use linear texel filtering.
      this.cmd.glassSampler??=gpu.createSampler({minFilter:'linear',magFilter:'linear',mipmapFilter:'linear'});
      entries.push({binding:1,resource:sampledView(this,source)},{binding:3,resource:this.cmd.glassSampler});
      if(!pipe.analytic)entries.push({binding:2,resource:sampledView(this,distance)});
    }
    const bind=useDyn
      ?cachedDynamicBindGroup(gpu,pipe.dynLayout.bgl,uniforms,range,entries,this.cmd.memory?.device?.profile)
      :gpu.createBindGroup({layout:pipelineLayout0(pipeline),entries});
    const dynOffsets=useDyn?((uOff&255)===0&&uOff<524288?(DYN_OFFSETS[uOff>>>8]??=[uOff]):[uOff]):null;
    const pb=pipe.bindings,pbl=pb.length;
    const vertices=new Array(pbl);
    for(let i=0;i<pbl;i++){
      const pair=this.vertex.get(pb[i]);check(pair,'missing vertex stream');
      const id=pair[0],offset=pair[1];
      // The indices can come from an earlier GPU blit. Bind the available
      // vertex range without walking the index stream on the CPU.
      const vsize=pipe.path?(firstInstance+instances)*24:(index||indirect)?this.cmd.objects.get(id)?.size-offset:(start+count)*pipe.buffers[i].arrayStride;
      vertices[i]=[this.get(id,offset,vsize),offset];
    }
    if(indirect)check(!snapshot,'indirect framebuffer fetch');
    const coverage=pipe.fixed&&!index&&!indirect&&!pipe.sampled&&pipe.buffers[0]?.arrayStride===16;
    const plan=snapshot&&fetchPlan(primitive,count,instances,this.cullMode,coverage);
    this.draws.push({pipe,pipeline,snapshot,plan,barrier:this.barrier,offset:this.visibilityOffset,stencilRef:this.stencilRef,blendColor:this.blendColor,bind,dynOffsets,vertices,scissor:this.scissor,viewport:this.viewport,count,start,instances,firstInstance,index,indirect});
    this.barrier=false;
  }
  end(){
    // An attachmentless, draw-free Metal encoder is an ordering point.
    // WebGPU disallows an empty pass. The command encoder already orders
    // all prior writes before subsequent reads, including fence operations.
    for(const entry of this.colors){
      if(!entry)continue;
      const {t,resolve,color,store}=entry;
      check(store<=3,'unset color store');
      // An unused second color with nothing to store never reaches a pass.
      if(color.loadOp==='clear'&&(color===this.color||store))replaceMip(t);
      color.storeOp=store&1?'store':'discard';
      if(store&2){
        check(resolve,'missing resolve attachment');
        color.resolveTarget=gpuView(resolve,0,1);
      }
      if(color!==this.color&&this.draws.some(d=>d.pipe.slot&&this.colors[d.pipe.slot]===entry||d.pipe.readMask&&this.colors[1]===entry||d.pipe.generic&&d.pipe.targetSlots.includes(this.colors.indexOf(entry)))){
        // The attachment clear writes only the selected color. Initialize
        // it once and preserve partial clears across changes of target.
        check(!resolve&&t.samples===1,'auxiliary resolve');
        if(!(store&1))this.sync(t,null);
        if(color.loadOp==='clear')this.encoder.beginRenderPass({colorAttachments:[{...color,storeOp:'store'}]}).end();
      }else if(color!==this.color&&(store&2||store===1&&color.loadOp==='clear')){
        if(!(store&1))this.sync(t,null);
        this.encoder.beginRenderPass({colorAttachments:[color]}).end();
        if(store&1)this.sync(t,true);
        if(store&2)this.sync(resolve,true);
      }
    }
    if(!this.color&&!this.depth)return;
    if(this.color?.storeOp==='discard')this.sync(this.target,null);
    checkFetchBudget(this.draws,this.target.width,this.target.height);
    const queries=visibilityQueries(this);
    // Explicit Metal barriers and framebuffer reads split the pass. Carry
    // all live attachments over the boundary, and resolve MSAA only once.
    let splits=0;
    for(const d of this.draws){
      if(d.snapshot&&!d.pipe.slot)splits+=d.plan.total;
      else if(d.pipe.generic&&(d.pipe.genericPass||d.genericFetches?.length))splits++;
      else if(d.pipe.slot||d.pipe.siri===70||d.pipe.vector?.prior||d.barrier)splits++;
    }
    const begin=reload=>{
      const color=this.color&&{...this.color};
      if(color&&reload)color.loadOp='load';
      if(color&&splits){color.storeOp='store';delete color.resolveTarget;}
      const depth=this.depth&&{...this.depth.item};
      if(depth)for(const aspect of ['depth','stencil']){
        if(!depth[aspect+'LoadOp'])continue;
        if(reload)depth[aspect+'LoadOp']='load';
        if(splits)depth[aspect+'StoreOp']='store';
      }
      return this.encoder.beginRenderPass({colorAttachments:color?[color]:[],
        depthStencilAttachment:depth||undefined,occlusionQuerySet:queries?.set});
    };
    check(!this.depth||!this.draws.some(d=>d.snapshot),'framebuffer fetch with depth');
    let pass=begin(false);
    let activePipeline=null,activeBind=null,activeDynOff=-1,activeViewport=null,activeScissor=null,activeBlend=null,activeStencil=-1,activeIdx=null;
    const activeVbBuf=[],activeVbOff=[];
    const setPass=p=>{
      pass=p;
      activePipeline=activeBind=activeViewport=activeScissor=activeBlend=activeIdx=null;
      activeDynOff=-1;activeStencil=-1;
      activeVbBuf.length=0;activeVbOff.length=0;
      return p;
    };
    const bind=d=>{
      if(d.offset!==undefined)queries.begin(pass);
      if(d.pipeline!==activePipeline){pass.setPipeline(d.pipeline);activePipeline=d.pipeline;}
      if(d.dynOffsets){
        const dyn0=d.dynOffsets[0];
        if(d.bind!==activeBind||dyn0!==activeDynOff){
          pass.setBindGroup(0,d.bind,d.dynOffsets);
          activeBind=d.bind;activeDynOff=dyn0;
        }
      }else if(d.bind!==activeBind||activeDynOff!==-1){
        pass.setBindGroup(0,d.bind);
        activeBind=d.bind;activeDynOff=-1;
      }
      if(this.depth?.item.stencilLoadOp&&d.stencilRef!==activeStencil){
        pass.setStencilReference(d.stencilRef);activeStencil=d.stencilRef;
      }
      for(let i=0;i<d.vertices.length;i++){
        const v=d.vertices[i];
        if(activeVbBuf[i]!==v[0]||activeVbOff[i]!==v[1]){
          pass.setVertexBuffer(i,v[0],v[1]);
          activeVbBuf[i]=v[0];activeVbOff[i]=v[1];
        }
      }
      if(d.blendColor&&(activeBlend===null||
         d.blendColor[0]!==activeBlend[0]||d.blendColor[1]!==activeBlend[1]||
         d.blendColor[2]!==activeBlend[2]||d.blendColor[3]!==activeBlend[3])){
        pass.setBlendConstant(d.blendColor);activeBlend=d.blendColor;
      }
      if(d.viewport&&(activeViewport===null||
         d.viewport[0]!==activeViewport[0]||d.viewport[1]!==activeViewport[1]||
         d.viewport[2]!==activeViewport[2]||d.viewport[3]!==activeViewport[3]||
         d.viewport[4]!==activeViewport[4]||d.viewport[5]!==activeViewport[5])){
        pass.setViewport(...d.viewport);activeViewport=d.viewport;
      }
      if(d.scissor&&(activeScissor===null||
         d.scissor[0]!==activeScissor[0]||d.scissor[1]!==activeScissor[1]||
         d.scissor[2]!==activeScissor[2]||d.scissor[3]!==activeScissor[3])){
        pass.setScissorRect(...d.scissor);activeScissor=d.scissor;
      }
      if(d.index&&(activeIdx===null||
         d.index.buffer!==activeIdx.buffer||d.index.format!==activeIdx.format||
         d.index.offset!==activeIdx.offset||d.index.size!==activeIdx.size)){
        pass.setIndexBuffer(d.index.buffer,d.index.format,d.index.offset,d.index.size);
        activeIdx=d.index;
      }
    };
    for(const d of this.draws){
      const auxiliary=d.pipe.slot?this.colors[d.pipe.slot]:null;
      const draw=(first,count,instances=d.instances,base=d.firstInstance)=>{
        bind(d);
        if(d.indirect){
          if(d.index)pass.drawIndexedIndirect(d.indirect.buffer,d.indirect.offset);
          else pass.drawIndirect(d.indirect.buffer,d.indirect.offset);
        }else if(d.index)pass.drawIndexed(count,instances,first,d.index.base,base);
        else pass.draw(count,instances,d.start+first,base);
        if(d.offset!==undefined)pass.endOcclusionQuery();
      };
      if(auxiliary)check(!this.depth&&!queries,'auxiliary state');
      const readSamples=d.pipe.siri===70||d.pipe.vector?.prior;
      if(!auxiliary&&!d.snapshot&&(readSamples||d.barrier)){
        pass.end();
        if(readSamples)snapshotSamples(this,d.scissor);
        splits--;
        setPass(begin(true));
      }
      if(d.pipe.generic&&(d.pipe.genericPass||d.genericFetches?.length)){
        pass.end();
        for(const {entry:{t,slice},copy} of d.genericFetches||[]){
          const [x,y,w,h]=d.scissor||[0,0,t.width,t.height];
          if(w&&h)this.encoder.copyTextureToTexture(
            {texture:t.handle,mipLevel:t.baseMip||0,origin:[x,y,(t.baseSlice||0)+slice]},
            {texture:copy,origin:[x,y,0]},[w,h]);
        }
        const colorAttachments=d.pipe.targetSlots.map(s=>{
          if(s===null)return null;
          const c=this.colors[s];
          return {...c.color,loadOp:'load',storeOp:'store'};
        });
        const ds=this.depth&&{...this.depth.item};
        if(ds)for(const aspect of ['depth','stencil']){
          if(!ds[aspect+'LoadOp'])continue;
          ds[aspect+'LoadOp']='load';ds[aspect+'StoreOp']='store';
        }
        setPass(this.encoder.beginRenderPass({
          colorAttachments,depthStencilAttachment:ds||undefined,occlusionQuerySet:queries?.set,
        }));
        draw(0,d.count);
        pass.end();
        for(const s of d.pipe.targetSlots){
          if(s!==null&&s>0&&this.colors[s]&&(this.colors[s].store&1))this.sync(this.colors[s].t,true);
        }
        splits--;
        setPass(begin(true));
        continue;
      }
      if(!auxiliary&&!d.snapshot){draw(0,d.count);continue;}
      // Read the previous result before each potentially overlapping
      // primitive. Preserve primary color while drawing into the mask.
      for(let i=0;i<(d.plan?.total??1);i++){
        pass.end();
        if(d.snapshot){
          const {t,slice}=auxiliary||this.colors[0];
          // Framebuffer inputs use integer fragment coordinates. Only
          // pixels inside the active scissor can be observed by this draw.
          const [x,y,w,h]=d.scissor||[0,0,t.width,t.height];
          if(w&&h)this.encoder.copyTextureToTexture({texture:t.handle,mipLevel:t.baseMip||0,origin:[x,y,(t.baseSlice||0)+slice]},
            {texture:d.snapshot,origin:[x,y,0]},[w,h]);
        }
        if(auxiliary){
          setPass(this.encoder.beginRenderPass({colorAttachments:[{...auxiliary.color,loadOp:'load',storeOp:'store'}]}));
        }else{splits--;setPass(begin(true));}
        if(d.plan){
          const {step,width,perInstance}=d.plan;
          draw((i%perInstance)*step,width,1,d.firstInstance+Math.floor(i/perInstance));
        }else draw(0,d.count);
      }
      if(auxiliary){
        pass.end();
        if(auxiliary.store&1)this.sync(auxiliary.t,true);
        splits--;setPass(begin(true));
      }
    }
    pass.end();
    queries?.resolve();
    if(this.color?.storeOp==='store')this.sync(this.target,true);
    if(this.color?.resolveTarget)this.sync(this.colors[0].resolve,true);
    if(this.depth?.depthStore&2)resolveDepthAttachment(this.cmd,this.encoder,this.depth,this.sync);
  }
}
