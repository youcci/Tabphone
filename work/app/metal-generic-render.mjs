// SPDX-License-Identifier: GPL-3.0-or-later
// Generic AIR->WGSL render pipeline translation, caching, and WebGPU resource
// binding for arbitrary Metal 2D/3D vertex+fragment shader pairs.
import {defaultTextureView,gpuView,pipelineLayout0,sampledView} from './metal-view.mjs';
import {check,u32,u64} from './metal-wire.mjs';

// Expanded Apple MTLVertexFormat -> WebGPU GPUVertexFormat mapping.
export const genericVertexFormats=new Map([
  [1,'uint8x2'],[3,'uint8x4'],[4,'sint8x2'],[6,'sint8x4'],
  [7,'unorm8x2'],[9,'unorm8x4'],[10,'snorm8x2'],[12,'snorm8x4'],
  [13,'uint16x2'],[15,'uint16x4'],[16,'sint16x2'],[18,'sint16x4'],
  [19,'unorm16x2'],[21,'unorm16x4'],[22,'snorm16x2'],[24,'snorm16x4'],
  [25,'float16x2'],[27,'float16x4'],
  [28,'float32'],[29,'float32x2'],[30,'float32x3'],[31,'float32x4'],
  [32,'sint32'],[33,'sint32x2'],[34,'sint32x3'],[35,'sint32x4'],
  [36,'uint32'],[37,'uint32x2'],[38,'uint32x3'],[39,'uint32x4'],
  [41,'unorm10-10-10-2'],
]);

const libraries=new WeakMap();
let nextLibrary=0;

function libId(lib){
  if(!libraries.has(lib))libraries.set(lib,++nextLibrary);
  return libraries.get(lib);
}

export function compileGenericRender(api,vsLib,vsName,vsConst,fsLib,fsName,fsConst,stageCache,diskCache){
  check(vsLib?.kind==='library'&&vsLib.next===vsLib.size,'incomplete vertex library');
  if(fsName)check(fsLib?.kind==='library'&&fsLib.next===fsLib.size,'incomplete fragment library');
  check(typeof api?.compile_generic_render==='function','generic render compiler unavailable');
  const vn=new TextEncoder().encode(vsName);
  const fn=new TextEncoder().encode(fsName||'');
  check(vn.length>0&&vn.length<=256&&fn.length<=256,'generic render entry name');
  const key=(vsConst.length<=8192&&fsConst.length<=8192)?
    `${libId(vsLib)}/${vsName}/${String.fromCharCode(...vsConst)}|${fsName?libId(fsLib):0}/${fsName}/${String.fromCharCode(...fsConst)}`:null;
  const hit=key&&stageCache?.get(key);
  if(hit)return hit;

  let diskKey=null;
  if(diskCache&&vsConst.length<=8192&&fsConst.length<=8192){
    vsLib._contentHash??=diskCache.hashBytes(vsLib.bytes);
    const fHash=fsName?(fsLib._contentHash??=diskCache.hashBytes(fsLib.bytes)):'0';
    const vcHash=vsConst.length?diskCache.hashBytes(vsConst):'0';
    const fcHash=fsConst.length?diskCache.hashBytes(fsConst):'0';
    diskKey=`gr:${vsLib._contentHash}:${vsName}:${vcHash}:${fHash}:${fsName}:${fcHash}`;
    const saved=diskCache.get(diskKey);
    if(saved?.code){
      let parsed=saved;
      if(!saved.meta&&saved.code.startsWith('//META ')){
        const snl=saved.code.indexOf('\n');
        if(snl>7)parsed={code:saved.code.slice(snl+1),meta:JSON.parse(saved.code.slice(7,snl)),textured:false,resources:0};
      }
      if(parsed.meta){
        if(key)stageCache?.put(key,parsed,key.length+parsed.code.length);
        return parsed;
      }
    }
  }

  const fsBytes=fsName?fsLib.bytes:new Uint8Array(0);
  const total=vsLib.size+vn.length+vsConst.length+fsBytes.length+fn.length+fsConst.length;
  const ptr=api.reserve(total);
  check(ptr,'generic render memory');
  const mem=new Uint8Array(api.memory.buffer,ptr,total);
  let at=0;
  mem.set(vsLib.bytes,at);at+=vsLib.size;
  mem.set(vn,at);at+=vn.length;
  if(vsConst.length){mem.set(vsConst,at);at+=vsConst.length;}
  if(fsBytes.length){mem.set(fsBytes,at);at+=fsBytes.length;}
  if(fn.length){mem.set(fn,at);at+=fn.length;}
  if(fsConst.length){mem.set(fsConst,at);}

  const n=api.compile_generic_render(vsLib.size,vn.length,vsConst.length,fsBytes.length,fn.length,fsConst.length);
  if(n<0&&n>=-80)throw Error('generic render '+new TextDecoder().decode(new Uint8Array(api.memory.buffer,api.result(),-n)));
  check(n>0&&n<=262144,'unsupported generic render shader');
  const fullCode=new TextDecoder().decode(new Uint8Array(api.memory.buffer,api.result(),n));
  const nl=fullCode.indexOf('\n');
  check(nl>7&&fullCode.startsWith('//META '),'generic render metadata');
  const meta=JSON.parse(fullCode.slice(7,nl));
  const stage={code:fullCode.slice(nl+1),meta,textured:false,resources:0};
  if(key)stageCache?.put(key,stage,key.length+stage.code.length);
  if(diskKey)diskCache.put(diskKey,{code:fullCode,textured:false,resources:0});
  return stage;
}

function makeStaticSampler(gpu,spec){
  const desc={
    addressModeU:spec.u,addressModeV:spec.v,addressModeW:spec.w,
    minFilter:spec.min,magFilter:spec.mag,mipmapFilter:spec.mip,
  };
  if(spec.cmp)desc.compare=spec.cmp;
  return gpu.createSampler(desc);
}

export async function buildGenericRenderPipeline(cmd,id,bytes,v,vs,fs,helpers){
  const {formats,checkColorSupport,colorTarget,stageCache,diskCache,pipeRecent,pipeDisk}=helpers;
  check(!u32(v,452)&&!u32(v,460),'generic linked functions unsupported');
  check(!u32(v,52)||fs.length>0,'empty fragment function name');
  if(!fs)check(!u32(v,52)&&!u32(v,76),'depth-only fragment state');
  const slots=u32(v,100),samples=u32(v,96),depth=u32(v,104),stencil=u32(v,108),flags=u32(v,112);
  check((samples===1||samples===4)&&slots<=8&&(flags===4||(flags===5&&samples===4)),'generic pipeline state');
  const depthFormat=depth||stencil?formats.get(depth||stencil)?.[0]:null;
  check((!depth||depthFormat?.startsWith('depth'))&&(!stencil||depthFormat?.endsWith('stencil8'))&&
    (!depth||!stencil||depth===stencil),'generic depth-stencil format');

  const params=p=>{
    const at=u32(v,p),n=u32(v,p+4);
    if(!n)return new Uint8Array();
    check(n<=128&&at>=496&&at+40*n<=bytes.length,'generic function constants');
    return bytes.subarray(at,at+40*n);
  };
  const vsLib=cmd.objects.get(u64(v,24));
  const fsLib=fs?cmd.objects.get(u64(v,32)):null;
  const compiled=compileGenericRender(
    cmd.compiler,vsLib,vs,params(64),fsLib,fs,fs?params(72):new Uint8Array(),stageCache,diskCache);
  const {code,meta}=compiled;

  // Build vertex buffers & attributes (supports 0..8 buffers, per-vertex AND per-instance stepMode).
  const bindings=[],buffers=[];
  const layoutOffset=u32(v,80),layoutCount=u32(v,84);
  const attrOffset=u32(v,88),attrCount=u32(v,92);
  check(layoutCount<=8&&attrCount<=31,'generic vertex layout count');
  if(layoutCount>0){
    check(layoutOffset>=496&&layoutOffset+layoutCount*16<=bytes.length,'generic vertex layout range');
    for(let i=0;i<layoutCount;i++){
      const p=layoutOffset+i*16,slot=u32(v,p),arrayStride=u32(v,p+4);
      const stepFn=u32(v,p+8),stepRate=u32(v,p+12);
      check(slot<31&&arrayStride>0&&arrayStride<=2048&&(stepFn===1||stepFn===2)&&stepRate===1,'generic vertex stride');
      bindings.push(slot);
      buffers.push({arrayStride,stepMode:stepFn===2?'instance':'vertex',attributes:[]});
    }
  }
  if(attrCount>0){
    check(attrOffset>=496&&attrOffset+attrCount*16<=bytes.length,'generic vertex attr range');
    const usedAttrs=new Set(meta.attrs.map(a=>a[0]));
    for(let i=0;i<attrCount;i++){
      const p=attrOffset+i*16,shaderLocation=u32(v,p),fmt=genericVertexFormats.get(u32(v,p+4));
      const bIdx=bindings.indexOf(u32(v,p+12));
      if(!usedAttrs.has(shaderLocation))continue;
      check(bIdx>=0&&fmt,'generic vertex attr '+shaderLocation+' fmt '+u32(v,p+4));
      buffers[bIdx].attributes.push({shaderLocation,format:fmt,offset:u32(v,p+8)});
    }
  }
  // Drop unused vertex buffer layouts (those with 0 active shader attributes).
  const activeBindings=[],activeBuffers=[];
  for(let i=0;i<buffers.length;i++){
    if(buffers[i].attributes.length>0){
      activeBindings.push(bindings[i]);
      activeBuffers.push(buffers[i]);
    }
  }

  // Build color targets (supports depth-only [], single target, sparse target, and MRT).
  const colorMap=new Map(meta.colors.map(([att,kind,lanes])=>[att,{kind,lanes}]));
  const maxAtt=meta.colors.length?Math.max(...meta.colors.map(c=>c[0])):-1;
  const targets=[];
  const targetSlots=[];
  let primaryFormat=null;
  if(fs&&maxAtt>=0){
    check(maxAtt<slots,'generic color attachment count');
    for(let i=0;i<=maxAtt;i++){
      if(!colorMap.has(i)){
        targets.push(null);
        targetSlots.push(null);
        continue;
      }
      const rawFmt=u32(v,128+i*40);
      if(!rawFmt){
        targets.push(null);
        targetSlots.push(null);
        continue;
      }
      checkColorSupport(cmd,rawFmt);
      const format=formats.get(rawFmt)?.[0];
      check(format,'generic color format '+rawFmt);
      if(format.endsWith('32float')&&u32(v,132+i*40)&&!cmd.gpu.features.has('float32-blendable'))
        throw Error('generic float32 blend unsupported on adapter');
      const ct=colorTarget(new DataView(v.buffer,v.byteOffset+40*i,v.byteLength-40*i),format);
      targets.push(ct);
      targetSlots.push(i);
      if(primaryFormat===null)primaryFormat=format;
    }
  }
  if(!targets.length)check(!!depthFormat,'generic pipeline requires color or depth attachment');

  const gpu=cmd.gpu;
  const key='GR:'+JSON.stringify([activeBuffers,targets,samples,flags,depthFormat,!!fs])+code;
  let baked=pipeRecent.get(key);
  if(!baked&&pipeDisk){
    baked=await pipeDisk.get(key);
    if(baked)pipeRecent.put(key,baked);
  }
  if(!baked){
    gpu.pushErrorScope('validation');
    let ready,error,descriptor;
    try{
      const module=gpu.createShaderModule({label:'Guest Generic Metal',code});
      descriptor={
        layout:'auto',
        vertex:{module,entryPoint:'vs',buffers:activeBuffers},
        primitive:{frontFace:'cw'},
        multisample:{count:samples,alphaToCoverageEnabled:!!(flags&1)},
      };
      if(fs)descriptor.fragment={module,entryPoint:'fs',targets};
      if(depthFormat)descriptor.depthStencil={format:depthFormat,depthWriteEnabled:false,depthCompare:'always'};
      ready=gpu.createRenderPipelineAsync(descriptor);
    }finally{error=gpu.popErrorScope();}
    const [handle,failure]=await Promise.all([ready,error]).catch(async cause=>{
      const info=await descriptor.vertex.module.getCompilationInfo();
      const first=info.messages.find(m=>m.type==='error');
      if(first)throw Error('WGSL '+first.lineNum+' '+first.message);
      throw cause;
    });
    check(!failure,'generic pipeline validation: '+(failure?.message||''));
    baked={handle,descriptor};
    pipeRecent.put(key,baked);
    pipeDisk?.put(key,{
      label:'Guest Generic Metal',buffers:activeBuffers,targets:fs?targets:null,
      samples,flags,depthFormat,code,
    });
  }

  const staticSamplers=[
    ...(meta.vss||[]).map(spec=>({binding:spec.b,sampler:makeStaticSampler(gpu,spec)})),
    ...(meta.fss||[]).map(spec=>({binding:spec.b,sampler:makeStaticSampler(gpu,spec)})),
  ];
  const singleSlot0=targetSlots.length===1&&targetSlots[0]===0;
  const genericPass=!singleSlot0;
  cmd.objects.set(id,{
    kind:'pipeline',size:0,generic:true,genericMeta:meta,genericPass,
    pipeline:baked.handle,descriptor:baked.descriptor,
    bindings:activeBindings,buffers:activeBuffers,
    format:primaryFormat,depthFormat,samples,targetSlots,
    staticSamplers,slot:0,variants:new Map(),
  });
  cmd.log('Translated generic Metal pair '+vs+(fs?' + '+fs:' (depth-only)'));
  return true;
}

function genericTextureView(render,t,dim,kind){
  if(t.aspect){
    return t.handle.createView({
      aspect:'depth-only',
      dimension:dim==='2d-array'?'2d-array':dim==='cube'?'cube':dim==='cube-array'?'cube-array':'2d',
      baseMipLevel:t.baseMip??0,mipLevelCount:t.mips,
      baseArrayLayer:t.baseSlice??0,arrayLayerCount:t.slices??1,
    });
  }
  if(dim==='2d'&&kind==='f'&&(t.alphaOnly||t.format==='rgba16unorm')){
    return sampledView(render,t);
  }
  if(dim==='1d'){
    return t.handle.createView({
      format:t.format,dimension:'1d',
      baseMipLevel:t.baseMip??0,mipLevelCount:t.mips,
    });
  }
  return gpuView(t,0,t.mips,0,dim!=='2d'&&dim!=='2d-ms');
}

export function bindGenericRender(render,pipe,pipeline,start,count,instances,firstInstance,index,indirect){
  const {cmd}=render,{gpu}=cmd,meta=pipe.genericMeta;
  const entries=[];
  const align=gpu.limits.minStorageBufferOffsetAlignment||256;

  // 1. Bind vertex & fragment storage buffers with exact unaligned offset delta via _boff.
  const totalBufs=meta.vb.length+meta.fb.length;
  const boffWords=totalBufs?new Uint32Array(Math.ceil(totalBufs/4)*4):null;
  let bi=0;
  const bindBuf=(table,slot,binding,writable)=>{
    const pair=table.get(slot);
    check(pair,'missing generic buffer slot '+slot);
    const [id,offset]=pair;
    const obj=cmd.objects.get(id);
    check(obj?.kind==='buffer'&&offset>=0&&offset<obj.size,'generic buffer range');
    const aligned=offset-(offset%align);
    const skip=offset-aligned;
    const avail=obj.size-aligned;
    const size=Math.max(4,Math.ceil(avail/4)*4);
    const buffer=render.get(id,aligned,avail,writable,size!==avail);
    boffWords[bi++]=skip;
    entries.push({binding,resource:{buffer,offset:aligned,size}});
  };
  for(const [slot,binding] of meta.vb)bindBuf(render.vertex,slot,binding,false);
  for(const [slot,binding,rw] of meta.fb)bindBuf(render.fragment,slot,binding,!!rw);
  if(meta.boff!==null&&meta.boff!==undefined&&boffWords){
    const ubuf=gpu.createBuffer({size:boffWords.byteLength,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    gpu.queue.writeBuffer(ubuf,0,boffWords);
    render.scratch.push(ubuf);
    entries.push({binding:meta.boff,resource:{buffer:ubuf}});
  }

  // 2. Bind vertex & fragment textures (1D/2D/2D-array/2D-MS/3D/Cube/Cube-array/Depth).
  const bindTex=(table,slot,binding,dim,kind)=>{
    const t=table.get(slot);
    check(t?.kind==='texture'&&!t.packed,'missing generic texture slot '+slot);
    if(!render.inputs.has(t)&&!t.aspect)render.sync(t,false);
    render.inputs.add(t);
    entries.push({binding,resource:genericTextureView(render,t,dim,kind)});
  };
  for(const [slot,binding,dim,kind] of meta.vt)bindTex(render.vertexTextures,slot,binding,dim,kind);
  for(const [slot,binding,dim,kind] of meta.ft)bindTex(render.textures,slot,binding,dim,kind);

  // 3. Bind vertex & fragment samplers + static constexpr samplers.
  const bindSmp=(table,slot,binding,isCmp)=>{
    const s=table.get(slot);
    check(s?.kind==='sampler','missing generic sampler slot '+slot);
    if(isCmp)check(!!s.descriptor?.compare,'comparison sampler required at slot '+slot);
    entries.push({binding,resource:s.state});
  };
  for(const [slot,binding,isCmp] of meta.vs)bindSmp(render.vertexSamplers,slot,binding,!!isCmp);
  for(const [slot,binding,isCmp] of meta.fs)bindSmp(render.samplers,slot,binding,!!isCmp);
  for(const {binding,sampler} of pipe.staticSamplers)entries.push({binding,resource:sampler});

  // 4. Bind fragment color inputs (framebuffer fetch snapshots).
  const genericFetches=[];
  for(const [att,binding] of meta.fc){
    const entry=render.colors[att];
    check(entry&&entry.t.samples===1,'generic framebuffer fetch slot '+att);
    const {t}=entry;
    const pool=render.scratch.framebufferCopies??=new Map();
    const key='gfc/'+att+'/'+t.format+'/'+t.width+'/'+t.height;
    let copy=pool.get(key);
    if(!copy){
      render.reserve(t.width*t.height*t.bpp);
      copy=cmd.takeFbCopy?cmd.takeFbCopy(t.format,t.width,t.height,t.bpp):gpu.createTexture({
        size:[t.width,t.height],format:t.format,
        usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING,
      });
      render.scratch.push(copy);
      pool.set(key,copy);
    }
    genericFetches.push({entry,copy});
    entries.push({binding,resource:defaultTextureView(copy)});
  }

  const bind=gpu.createBindGroup({layout:pipelineLayout0(pipeline),entries});
  const vertices=pipe.bindings.map((slot,i)=>{
    const pair=render.vertex.get(slot);
    check(pair,'missing generic vertex stream '+slot);
    const [id,offset]=pair;
    const bufLayout=pipe.buffers[i];
    const obj=cmd.objects.get(id);
    const size=bufLayout.stepMode==='instance'
      ?(firstInstance+instances)*bufLayout.arrayStride
      :(index||indirect)?(obj?.size-offset):(start+count)*bufLayout.arrayStride;
    return [render.get(id,offset,size),offset];
  });
  return {bind,vertices,genericFetches};
}
