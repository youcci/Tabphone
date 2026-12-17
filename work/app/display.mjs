import {translateGlass} from './metal.mjs';
import {BACKDROP,GLASS,LENS,OVERLAY} from './material-pass.mjs';
import {Layers} from './layers.mjs';
import {BlendQueue} from './blend.mjs';
import {Glass} from './glass.mjs';
// Translate IOSurface swaps and packed RGBA panel frames. Keep one
// source texture resident so resizing the view never needs a guest redraw.
const shader = `
struct Vertex {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
}
@vertex fn vertex(@builtin(vertex_index) n: u32) -> Vertex {
  let uv = vec2f(f32((n << 1u) & 2u), f32(n & 2u));
  return Vertex(vec4f(uv * vec2f(2, -2) + vec2f(-1, 1), 0, 1), uv);
}
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;
@fragment fn fragment(in: Vertex) -> @location(0) vec4f {
  // A wider footprint on small screens keeps thin text strokes visible.
  // Leave native-size pixels and magnified pixels on a single bilinear tap.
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

export class Display {
  constructor(canvas, changed, glassEnabled=true) {
    this.glassEnabled = glassEnabled;
    this.canvas = canvas;
    this.changed = changed;
    this.ready = this.prepare();
  }
  async prepare() {
    try {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter || adapter.info?.isFallbackAdapter || this.closed || this.software) return;
      const device = await adapter.requestDevice();
      if (this.closed || this.software) { device.destroy(); return; }
      this.device = device;
      device.lost.then(() => this.fallback());
      device.addEventListener('uncapturederror', () => this.fallback());
      const format = navigator.gpu.getPreferredCanvasFormat();
      const module = device.createShaderModule({code:shader});
      const pipeline = await device.createRenderPipelineAsync({
        layout:'auto', vertex:{module,entryPoint:'vertex'},
        fragment:{module,entryPoint:'fragment',targets:[{format}]}
      });
      if (this.closed || this.software) return;
      this.pipeline = pipeline;
      this.glass = new Glass(device);
      if (!await this.glass.ready) {
        this.glass?.close();
        this.glass = null;
      }
      if (this.closed || this.software) return;
      this.layers = new Layers(this,format);
      this.sampler = device.createSampler({magFilter:'linear', minFilter:'linear'});
      this.ctx = this.canvas.getContext('webgpu');
      this.ctx.configure({device,format,alphaMode:'opaque'});
      this.observer = new ResizeObserver(() => {
        if (this.texture && this.resize()) this.draw();
      });
      this.observer.observe(this.canvas);
    } catch { this.fallback(); }
  }
  async attachBlends(slots) {
    await this.ready;
    if(this.closed||!this.ctx)return;
    const c=this.canvas;
    const counters=['blends','expansions','resamples','packs','masks','matrices','tints','halfSpans','mergeTables','lumaTables'];
    const totals=counters.map(()=>0);
    let pixels=0;
    this.blends=new BlendQueue(this.device,slots,(n,ms,op)=>{
      c.dataset[counters[op]]=++totals[op];
      if(counters[op]==='mergeTables'||counters[op]==='lumaTables')return;
      c.dataset.processedPixels=pixels+=op===3?n*2:n;
    },kind=>this.materialCommand(kind));
    await this.blends.start();
  }
  materialCommand(kind) {
    if(!this.glassEnabled||!this.glass||!this.ctx||this.closed||document.hidden)return;
    const source=this.layers?.current||this.pendingSurface?null:this.texture;
    const {material,capture}=this.glass;
    const state=this.canvas.dataset;
    const pending=capture.pending;
    if(source){
      // A pull can span multiple refreshes. Pair the command with the
      // exact surface submitted to WebGPU, even without pointer input.
      if(kind===OVERLAY&&state.glass<4&&(pending?.view||!pending?.filtered&&!pending?.confirmed)){
        this.beginBackdrop();
      }else if((kind===GLASS||kind===BACKDROP||kind===LENS)&&state.glass==='0'&&
               !pending&&this.last.command==='SwapEnd'&&this.last.format==='bgra8unorm'){
        this.beginBackdrop(true);
      }
    }
    material.submit(kind,capture.pending,source);
    state.materialRequests=material.requests;
    state.materialKinds=material.kinds;
    state.prepared=material.prepared;
  }
  resize() {
    const c = this.canvas;
    const rect = c.getBoundingClientRect();
    const {w,h} = this.last;
    const scale = Math.min(devicePixelRatio * Math.min(rect.width/w,rect.height/h),
                           this.device.limits.maxTextureDimension2D / Math.max(w,h));
    const width = Math.max(1,Math.round(w*scale)), height = Math.max(1,Math.round(h*scale));
    if (c.width === width && c.height === height) return false;
    c.width = width; c.height = height;
    return true;
  }
  draw() {
    try {
      const encoder = this.device.createCommandEncoder();
      if(this.pendingSurface){
        this.pendingSurface=false;
        if(this.glassEnabled && this.glass){
          this.canvas.dataset.glass=this.glass.encode(encoder,this.texture,this.last);
          this.canvas.dataset.metal=this.glass.variants?this.canvas.dataset.glass:0;
          this.canvas.dataset.metalVariants=this.glass.variants;
          this.canvas.dataset.backdrop=this.glass.capture.count;
          this.canvas.dataset.captured=this.glass.capture.fresh;
          this.canvas.dataset.earlyBackdrop=+this.glass.early;
          this.canvas.dataset.mixedBackdrop=+this.glass.mixed;
          this.canvas.dataset.materialShapes=this.glass.shaped;
        }else {
          delete this.canvas.dataset.glass;
          delete this.canvas.dataset.metal;
          delete this.canvas.dataset.metalVariants;
          delete this.canvas.dataset.backdrop;
          delete this.canvas.dataset.captured;
        }
      }
      if(this.layers?.current)this.layers.prepare(encoder);
      const pass = encoder.beginRenderPass({colorAttachments:[{
        view:this.ctx.getCurrentTexture().createView(), loadOp:'clear', storeOp:'store',
        clearValue:[0,0,0,1]
      }]});
      if(this.layers?.current)this.layers.encode(pass);
      else {
        pass.setPipeline(this.pipeline);
        pass.setBindGroup(0,this.bind);
      }
      pass.draw(3);
      pass.end();
      this.device.queue.submit([encoder.finish()]);
    } catch { this.fallback(); }
  }
  upload() {
    const {w,h,pixels,stride}=this.last;
    this.device.queue.writeTexture({texture:this.texture},pixels,{bytesPerRow:stride||4*w},[w,h]);
    this.pendingSurface=true;
    if(!this.layers?.raf)this.draw();
  }
  async loadMetal(file,bytes) {
    await this.ready;
    if(this.closed||!this.glassEnabled||!this.glass||!this.ctx||this.compiler)return;
    const controller=this.compiler=new AbortController();
    const status=this.canvas.dataset;
    status.metalState='loading';
    try{
      const source=await translateGlass(file,bytes('metal-worker'),bytes('metal-wasm'),controller.signal);
      if(controller.signal.aborted)return;
      await this.glass.installMetal(source);
      if(controller.signal.aborted)return;
      status.metalState='ready';
      if(this.last&&this.texture&&this.glassEnabled)this.upload();
    }catch{
      if(!controller.signal.aborted)status.metalState='fallback';
    }
  }
  setGlass(enabled) {
    if(this.glassEnabled===enabled)return;
    this.glassEnabled=enabled;
    if(!enabled)this.clearBackdrop();
    if(!this.ctx||!this.texture||!this.glass)return;
    if(this.layers?.current)this.layers.filter=this.layers.edgeSource;
    try { this.upload(); } catch { this.fallback(); }
  }
  beginBackdrop(view=false) {
    const capture=this.glass.capture;
    capture.begin(this.last,performance.now(),view);
    clearTimeout(this.pullTimeout);
    this.pullTimeout=setTimeout(()=>{capture.pending=null;},view?6000:30000);
  }
  pull(phase,x,y) {
    const capture=this.glass?.capture;
    if(!capture||!this.glassEnabled||!this.last)return;
    if(phase===0){
      capture.pending=null;
      if(x>=.67&&y<=.055&&!this.layers?.current&&this.canvas.dataset.glass<4){
        this.beginBackdrop();
      }
    }else if(phase===3||(phase===2&&y<.12))capture.pending=null;
  }
  clearBackdrop() {
    clearTimeout(this.pullTimeout);
    this.glass?.capture.reset();
    if(!this.glassEnabled||this.closed)this.glass?.material?.reset();
    for(const key of ['materialRequests','materialKinds','prepared','earlyBackdrop','mixedBackdrop','materialShapes'])
      delete this.canvas.dataset[key];
    delete this.canvas.dataset.backdrop;
    delete this.canvas.dataset.captured;
  }
  show(frame) {
    const {w,h} = frame;
    const previous = this.last;
    const changed = !previous || w!==previous.w || h!==previous.h ||
                    frame.format!==previous.format;
    if(changed||!this.layers?.rebase(frame.rebase,frame))this.layers?.cancel();
    this.last = frame;
    if (!this.ctx) {
      this.fallback();
    } else {
      try {
        if (changed) {
          this.texture?.destroy();
          this.texture = this.device.createTexture({size:[w,h],format:frame.format||'rgba8unorm',
            usage:GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING |
                  GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT});
          this.bind = this.device.createBindGroup({layout:this.pipeline.getBindGroupLayout(0),
            entries:[{binding:0,resource:this.texture.createView()},{binding:1,resource:this.sampler}]});
          this.resize();
          this.changed('WebGPU',w,h);
        }
        // Stage the new surface before the next animation callback.
        // writeTexture snapshots its input, so the prior pixel buffer
        // can return to the worker before the render pass is submitted.
        this.upload();
      } catch { this.fallback(); }
    }
    // Retain the newest CPU buffer for device loss and plane matching.
    return previous?.pixels;
  }
  fallback() {
    if (this.closed) return;
    if (!this.software) {
      this.software = true;
      this.release();
    }
    if (!this.last) return;
    const {w,h} = this.last;
    if (!this.paint || this.canvas.width!==w || this.canvas.height!==h) {
      this.canvas.width=w; this.canvas.height=h;
      this.paint=this.canvas.getContext('2d',{alpha:false});
      this.changed('Canvas',w,h);
    }
    this.paint.putImageData(new ImageData(recover(this.last),w,h),0,0);
  }
  release() {
    this.clearBackdrop();
    delete this.canvas.dataset.glass;
    this.compiler?.abort();
    delete this.canvas.dataset.metal;
    delete this.canvas.dataset.metalVariants;
    delete this.canvas.dataset.metalState;
    this.glass?.close();
    this.glass=null;
    this.layers?.cancel();
    this.layers=null;
    this.blends?.close();
    this.observer?.disconnect();
    this.texture?.destroy();
    this.texture = null;
    this.device?.destroy();
    if (this.ctx || this.paint) {
      // Canvas context type is permanent. Keep the parent and its input handlers.
      const fresh = this.canvas.cloneNode(false);
      this.canvas.replaceWith(fresh);
      this.canvas = fresh;
      this.ctx = this.paint = null;
    }
  }
  close() {
    this.closed = true;
    this.release();
    this.last = null;
  }
}

// Device loss can race a SwapEnd already in transit. Draw that last surface
// once in software while the worker returns to the guest's panel service.
export function recover({pixels,format,w,h,stride=w*4}){
  if(!format||format==='rgba8unorm'){
    if(stride===w*4)return new Uint8ClampedArray(pixels,0,w*h*4);
    const packed=new Uint8ClampedArray(w*h*4);
    for(let y=0;y<h;y++)packed.set(new Uint8Array(pixels,y*stride,w*4),y*w*4);
    return packed;
  }
  const out=new Uint8ClampedArray(w*h*4);
  const half=format==='rgba16float';
  const src=new DataView(pixels);
  for(let y=0,d=0;y<h;y++){
    for(let x=0,i=y*stride;x<w;x++,i+=half?8:4){
      if(half){
        for(let j=0;j<3;j++){
          const bits=src.getUint16(i+2*j,true),e=(bits>>10)&31,m=bits&1023;
          out[d++]=bits>>15||e===31&&m?0:e>=15?255:Math.round(255*(e?1024+m:m)*2**((e||1)-25));
        }
      }else{
        out[d++]=src.getUint8(i+2);out[d++]=src.getUint8(i+1);out[d++]=src.getUint8(i);
      }
      out[d++]=255;
    }
  }
  return out;
}
