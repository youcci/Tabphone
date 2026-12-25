import {compatibleViews} from './metal-view.mjs';

// kPresent names the IOSurface chosen by the framebuffer driver. Every
// staged picture must be independent of the guest by the time we acknowledge it.
const offscreenShader=`
struct Vertex { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vertex(@builtin(vertex_index) n: u32) -> Vertex {
  let uv = vec2f(f32((n << 1u) & 2u), f32(n & 2u));
  return Vertex(vec4f(uv * vec2f(2, -2) + vec2f(-1, 1), 0, 1), uv);
}
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;
@fragment fn fragment(in: Vertex) -> @location(0) vec4f {
  let texel = 1.0 / vec2f(textureDimensions(source));
  let span = fwidth(in.uv);
  if (all(span <= texel * 1.01)) {
    return vec4f(textureSampleLevel(source, linearSampler, in.uv, 0).rgb, 1);
  }
  let d = 0.25 * span;
  let e = vec2f(d.x, -d.y);
  let sum = textureSampleLevel(source, linearSampler, in.uv - d, 0)
          + textureSampleLevel(source, linearSampler, in.uv + d, 0)
          + textureSampleLevel(source, linearSampler, in.uv - e, 0)
          + textureSampleLevel(source, linearSampler, in.uv + e, 0);
  return vec4f(sum.rgb * 0.25, 1);
}`;

export function prewarmDisplayPipeline(gpu,owner){
  if(!gpu?.createRenderPipelineAsync||owner.offscreenPipeline)return;
  try{
    const format=globalThis.navigator?.gpu?.getPreferredCanvasFormat?.();
    if(!format)return;
    const module=gpu.createShaderModule({code:offscreenShader});
    gpu.createRenderPipelineAsync({
      layout:'auto',
      vertex:{module,entryPoint:'vertex'},
      fragment:{module,entryPoint:'fragment',targets:[{format}]}
    }).then(p=>{owner.offscreenPipeline??={format,pipeline:p};}).catch(()=>{});
  }catch{}
}

export class MetalDisplay {
  constructor(w,h,show){
    Object.assign(this,{w,h,show});
    this.frames=new Map();
    this.pending=new Map();
    this.gpuFrames=new Map();
    this.gpuPool=[];
    this.presentedSurfaces=new Set();
    this.multiClientSurfaces=new Set();
    this.surfaceOwner=new Map();
    this.inFlight=new Set();
    this.presentChain=Promise.resolve();
    this.pendingPresents=0;
    this.sequence=0;
    this.offscreen=null;
    this.directPresentFast=typeof LAB_DIRECT_PRESENT_FAST!=='undefined'&&Number(LAB_DIRECT_PRESENT_FAST)===1;
    this.vsync=typeof LAB_VSYNC_PRESENT!=='undefined'&&LAB_VSYNC_PRESENT&&typeof requestAnimationFrame==='function';
    this.held=null;
  }
  noteSurfaceClient(surface,clientId){
    if(!surface)return false;
    const prev=this.surfaceOwner.get(surface);
    if(prev===undefined){
      this.surfaceOwner.set(surface,clientId);
      return false;
    }
    if(prev!==clientId&&!this.multiClientSurfaces.has(surface)){
      this.multiClientSurfaces.add(surface);
      return true;
    }
    return false;
  }
  attachOffscreen(gpu,canvas,prewarmed=null){
    const ctx=canvas.getContext('webgpu');
    if(!ctx)return false;
    const limit=gpu.limits?.maxTextureDimension2D??4096;
    if(canvas.width>limit)canvas.width=limit;
    if(canvas.height>limit)canvas.height=limit;
    const format=navigator.gpu.getPreferredCanvasFormat();
    ctx.configure({device:gpu,format,alphaMode:'opaque'});
    let pipeline=prewarmed&&prewarmed.format===format?prewarmed.pipeline:null;
    if(!pipeline){
      const module=gpu.createShaderModule({code:offscreenShader});
      pipeline=gpu.createRenderPipeline({
        layout:'auto',
        vertex:{module,entryPoint:'vertex'},
        fragment:{module,entryPoint:'fragment',targets:[{format}]}
      });
    }
    const sampler=gpu.createSampler({magFilter:'linear',minFilter:'linear'});
    this.offscreen={gpu,canvas,ctx,format,pipeline,sampler,lastTex:null,lastBind:null};
    return true;
  }
  resizeOffscreen(width,height){
    if(!this.offscreen||width<1||height<1)return;
    const {canvas,gpu}=this.offscreen;
    const limit=gpu.limits?.maxTextureDimension2D??4096;
    const w=Math.min(Math.max(1,Math.round(width)),limit);
    const h=Math.min(Math.max(1,Math.round(height)),limit);
    if(canvas.width!==w||canvas.height!==h){
      canvas.width=w;canvas.height=h;
      if(this.offscreen.lastBind)this.drawOffscreen(this.offscreen.lastBind);
    }
  }
  drawOffscreen(bind){
    const o=this.offscreen;
    if(!o)return;
    const timing=this.metalTiming,start=timing?performance.now():0;
    const encoder=o.gpu.createCommandEncoder();
    const pass=encoder.beginRenderPass({colorAttachments:[{
      view:o.ctx.getCurrentTexture().createView(),loadOp:'clear',storeOp:'store',
      clearValue:[0,0,0,1]
    }]});
    pass.setPipeline(o.pipeline);
    pass.setBindGroup(0,bind);
    pass.draw(3);
    pass.end();
    o.gpu.queue.submit([encoder.finish()]);
    if(timing){
      timing.canvasSubmits=(timing.canvasSubmits||0)+1;
      timing.canvasSubmitMs=(timing.canvasSubmitMs||0)+performance.now()-start;
    }
  }
  showSoftware(frame){
    const o=this.offscreen;
    if(!o||!frame?.pixels)return false;
    this.showHeld();
    const format=frame.format||'rgba8unorm';
    const w=frame.w,h=frame.h;
    if(!o.swTex||o.swW!==w||o.swH!==h||o.swFmt!==format){
      o.swTex?.destroy();
      o.swTex=o.gpu.createTexture({size:[w,h],format,
        usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
      o.swBind=o.gpu.createBindGroup({layout:o.pipeline.getBindGroupLayout(0),
        entries:[{binding:0,resource:o.swTex.createView()},{binding:1,resource:o.sampler}]});
      o.swW=w;o.swH=h;o.swFmt=format;
    }
    o.gpu.queue.writeTexture({texture:o.swTex},frame.pixels,{bytesPerRow:frame.stride||4*w},[w,h]);
    o.lastSlot=null;o.lastTex=o.swTex;o.lastBind=o.swBind;
    this.drawOffscreen(o.swBind);
    return true;
  }
  bindGpuTex(tex,format){
    const o=this.offscreen;
    const bind=o.gpu.createBindGroup({
      layout:o.pipeline.getBindGroupLayout(0),
      entries:[{binding:0,resource:tex.createView()},{binding:1,resource:o.sampler}]
    });
    return {tex,bind,format};
  }
  takeGpuTex(format,usage=0){
    const o=this.offscreen;
    const idx=this.gpuPool.findIndex(t=>t.format===format&&(!usage||t.tex.usage===usage));
    if(idx>=0)return this.gpuPool.splice(idx,1)[0];
    const tex=o.gpu.createTexture({
      size:[this.w,this.h],format,
      usage:usage||(GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING),
      ...(usage?{viewFormats:compatibleViews(format)}:{})
    });
    const slot=this.bindGpuTex(tex,format);
    if(usage)o.directSlots.set(tex,slot);
    return slot;
  }
  releaseGpuTex(entry){
    if(!entry)return;
    if(this.offscreen&&entry.tex===this.offscreen.lastTex)return;
    if(this.gpuPool.length<4)this.gpuPool.push(entry);
    else entry.tex.destroy();
  }
  stageGpu(encoder,surface,info,stagedGpu,objects){
    if(!this.offscreen||!info?.texture?.handle)return false;
    const {linear,width:w,height:h,allocation,buffer,texture}=info;
    const format=linear?.scanout;
    const copyCompat=texture.format===format||(format==='bgra8unorm'&&texture.format==='bgra8unorm-srgb');
    if(!format||w!==this.w||h!==this.h||!copyCompat)return false;
    const tex=texture.handle;
    if(tex.usage!==undefined&&!(tex.usage&GPUTextureUsage.COPY_SRC))return false;
    const timing=this.metalTiming,start=timing?performance.now():0;
    // flushAll already wrote the full linear image to the resident buffer.
    // A sole, live owner can therefore give its texture to the display and
    // reload from that buffer on its next read. Never rotate a view or borrow
    // a guest texture across a delayed present, a resize or an event signal.
    const direct=this.directPresentFast&&buffer?.gpuResident&&buffer.gpuResidentSurface===surface&&
      allocation?.refs===1&&allocation.handle===tex&&objects?.get(allocation.ownerId)===texture&&
      texture.linear===linear&&!texture.xr&&!texture.ycbcr&&
      (format==='bgra8unorm'||format==='rgba16float')&&texture.format===format&&tex.format===format&&
      tex.dimension==='2d'&&tex.width===w&&tex.height===h&&tex.depthOrArrayLayers===1&&
      tex.sampleCount===1&&tex.mipLevelCount===1&&(tex.usage&GPUTextureUsage.TEXTURE_BINDING)&&
      (tex.usage&GPUTextureUsage.COPY_DST)&&(tex.usage&GPUTextureUsage.RENDER_ATTACHMENT);
    let exchange;
    if(direct){
      const slots=this.offscreen.directSlots??=new WeakMap();
      exchange=slots.get(tex);
      if(!exchange){exchange=this.bindGpuTex(tex,format);slots.set(tex,exchange);}
    }
    const slot=this.takeGpuTex(format,direct?tex.usage:0);
    if(!exchange)encoder.copyTextureToTexture({texture:tex},{texture:slot.tex},[w,h,1]);
    stagedGpu.set(surface,{allocation,buffer,slot,w,h,format,exchange});
    if(timing){
      timing.stageEncodeMs=(timing.stageEncodeMs||0)+performance.now()-start;
      if(exchange)timing.directStages=(timing.directStages||0)+1;
      else timing.copyStages=(timing.copyStages||0)+1;
    }
    return true;
  }
  commitGpu(writes,stagedGpu){
    for(const surface of writes.keys()){
      this.dropGpu(surface);
      this.frames.delete(surface);
      this.dropPending(surface);
      const frame=stagedGpu.get(surface);
      if(!frame)continue;
      if(frame.exchange){
        // Only after queue.submit succeeds. Until here slot is the spare,
        // so an aborted submission can return it without releasing guest data.
        const texture=writes.get(surface).texture;
        texture.handle=frame.allocation.handle=frame.slot.tex;
        frame.allocation._linearSynced=null;
        frame.slot=frame.exchange;
        frame.exchange=null;
      }
      this.gpuFrames.set(surface,frame);
    }
    while(this.gpuFrames.size>3){
      const oldestKey=this.gpuFrames.keys().next().value;
      const oldest=this.gpuFrames.get(oldestKey);
      this.gpuFrames.delete(oldestKey);
      this.releaseGpuTex(oldest.slot);
    }
  }
  // An IOSurface can switch from GPU staging to a mapped readback. An
  // unpresented older texture must not win over the new pixels in present().
  dropGpu(surface){
    const prev=this.gpuFrames.get(surface);
    if(!prev)return;
    this.gpuFrames.delete(surface);
    this.releaseGpuTex(prev.slot);
  }
  dropPending(surface){
    const prev=this.pending.get(surface);
    if(!prev)return;
    prev.cancelled=true;
    this.pending.delete(surface);
  }
  async waitSlot(){
    while(this.inFlight.size>=2){
      await Promise.race(this.inFlight);
    }
  }
  stageAsync(surface,info,to,address,n,restore,pool){
    const {buffer,linear,allocation,width:w,height:h}=info;
    const {offset,pitch:stride,scanout:format}=linear;
    const row=w*(format==='rgba16float'?8:4);
    const start=buffer.at+offset-address,len=stride*(h-1)+row;
    const entry={allocation,buffer,surface,w,h,stride,format,cancelled:false,pixels:null,ready:false};
    this.dropGpu(surface);
    this.frames.delete(surface);
    this.dropPending(surface);
    const p=Promise.resolve(to.mapAsync(GPUMapMode.READ)).then(()=>{
      try{
        if(!entry.cancelled){
          const mapped=new Uint8Array(to.getMappedRange(),0,n);
          restore?.(mapped);
          if(start>=0&&start+len<=mapped.length&&len<=32<<20){
            entry.pixels=mapped.buffer.slice(mapped.byteOffset+start,mapped.byteOffset+start+len);
          }
        }
      }finally{
        to.unmap();
        if(pool)pool.release(to);
        else to.destroy();
        entry.ready=true;
      }
    },()=>{
      try{to.destroy();}catch{}
      entry.ready=true;
    });
    entry.promise=p;
    this.inFlight.add(p);
    p.finally(()=>this.inFlight.delete(p));
    this.pending.set(surface,entry);
    while(this.pending.size>3){
      const oldestKey=this.pending.keys().next().value;
      this.dropPending(oldestKey);
    }
  }
  stage(writes,address,bytes,out){
    for(const [surface,{buffer,linear,allocation,width:w,height:h}] of writes){
      const {offset,pitch:stride,scanout:format}=linear;
      if(!format||w!==this.w||h!==this.h||!buffer?.at)continue;
      const row=w*(format==='rgba16float'?8:4);
      const start=buffer.at+offset-address,len=stride*(h-1)+row;
      if(start<0||start+len>bytes.length||len>32<<20)continue;
      if(!out.has(surface)&&out.size===2)out.delete(out.keys().next().value);
      const pixels=bytes.buffer.slice(bytes.byteOffset+start,bytes.byteOffset+start+len);
      out.set(surface,{allocation,buffer,message:{type:'frame',command:'SwapEnd',
        surface,w,h,stride,format,pixels}});
    }
  }
  commit(writes,staged){
    for(const surface of writes.keys()){
      this.dropGpu(surface);
      this.frames.delete(surface);
      this.dropPending(surface);
      if(staged.has(surface))this.frames.set(surface,staged.get(surface));
    }
    while(this.frames.size>2)this.frames.delete(this.frames.keys().next().value);
  }
  release(object){
    for(const [id,f] of this.frames)
      if(f.buffer===object||f.allocation===object.allocation)this.frames.delete(id);
    for(const [id,f] of this.pending)
      if(f.buffer===object||f.allocation===object.allocation)this.dropPending(id);
    for(const [id,f] of this.gpuFrames)
      if(f.buffer===object||f.allocation===object.allocation){
        this.gpuFrames.delete(id);this.releaseGpuTex(f.slot);
      }
  }
  // LAB_VSYNC_PRESENT: draw a GPU frame on the next host refresh. Only one is
  // held, and a newer frame pushes it out early, so none is ever dropped.
  showAtRefresh(emit){
    this.showHeld();
    this.held=emit;
    const show=()=>{if(this.held===emit)this.showHeld();};
    requestAnimationFrame(show);
    setTimeout(show,50); // A hidden tab gets no animation frames.
  }
  showHeld(){
    const emit=this.held;
    this.held=null;
    emit?.();
  }
  present(surface){
    if(!surface){
      this.frames.clear();
      for(const k of [...this.pending.keys()])this.dropPending(k);
      for(const [k,v] of this.gpuFrames){this.gpuFrames.delete(k);this.releaseGpuTex(v.slot);}
      return false;
    }
    this.presentedSurfaces.add(surface);
    const gf=this.gpuFrames.get(surface);
    if(gf&&this.offscreen){
      this.gpuFrames.delete(surface);
      const swap=++this.sequence;
      const draw=()=>{
        const prevSlot=this.offscreen.lastSlot;
        this.offscreen.lastSlot=gf.slot;
        this.offscreen.lastTex=gf.slot.tex;
        this.offscreen.lastBind=gf.slot.bind;
        this.drawOffscreen(gf.slot.bind);
        if(prevSlot&&prevSlot!==gf.slot)this.releaseGpuTex(prevSlot);
        this.onPresent?.();
        this.show({type:'frame',command:'SwapEnd',surface,w:gf.w,h:gf.h,format:gf.format,swap,directGpu:true});
      };
      const emitGpu=()=>this.vsync?this.showAtRefresh(draw):draw();
      if(this.pendingPresents>0){
        this.pendingPresents++;
        this.presentChain=this.presentChain.then(()=>{
          try{emitGpu();}finally{this.pendingPresents--;}
        });
      }else emitGpu();
      return true;
    }
    const pf=this.pending.get(surface);
    if(pf){
      this.pending.delete(surface);
      const swap=++this.sequence;
      if(pf.ready&&this.pendingPresents===0){
        if(!pf.pixels)return false;
        const msg={type:'frame',command:'SwapEnd',surface,w:pf.w,h:pf.h,stride:pf.stride,format:pf.format,pixels:pf.pixels,swap};
        this.show(msg,[msg.pixels]);
        return true;
      }
      this.pendingPresents++;
      this.presentChain=this.presentChain.then(()=>pf.promise).then(()=>{
        try{
          if(!pf.pixels)return;
          const msg={type:'frame',command:'SwapEnd',surface,w:pf.w,h:pf.h,stride:pf.stride,format:pf.format,pixels:pf.pixels,swap};
          this.show(msg,[msg.pixels]);
        }finally{this.pendingPresents--;}
      });
      return true;
    }
    const f=this.frames.get(surface);
    if(!f)return false;
    this.frames.delete(surface);
    f.message.swap=++this.sequence;
    if(this.pendingPresents>0){
      this.pendingPresents++;
      this.presentChain=this.presentChain.then(()=>{
        try{this.show(f.message,[f.message.pixels]);}finally{this.pendingPresents--;}
      });
    }else this.show(f.message,[f.message.pixels]);
    return true;
  }
  async flush(){
    await this.presentChain;
    this.showHeld();
    if(this.inFlight.size)await Promise.allSettled([...this.inFlight]);
  }
}
