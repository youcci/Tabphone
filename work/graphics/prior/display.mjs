// The panel delivers complete, tightly packed RGBA8 images. Keep a single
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
  constructor(canvas, changed) {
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
      this.sampler = device.createSampler({magFilter:'linear', minFilter:'linear'});
      this.ctx = this.canvas.getContext('webgpu');
      this.ctx.configure({device,format,alphaMode:'opaque'});
      this.observer = new ResizeObserver(() => {
        if (this.texture && this.resize()) this.draw();
      });
      this.observer.observe(this.canvas);
    } catch { this.fallback(); }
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
      const pass = encoder.beginRenderPass({colorAttachments:[{
        view:this.ctx.getCurrentTexture().createView(), loadOp:'clear', storeOp:'store',
        clearValue:[0,0,0,1]
      }]});
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0,this.bind);
      pass.draw(3);
      pass.end();
      this.device.queue.submit([encoder.finish()]);
    } catch { this.fallback(); }
  }
  show(frame) {
    const {w,h,pixels} = frame;
    const previous = this.last;
    const changed = !previous || w!==previous.w || h!==previous.h;
    this.last = frame;
    if (!this.ctx) {
      this.fallback();
    } else {
      try {
        if (changed) {
          this.texture?.destroy();
          this.texture = this.device.createTexture({size:[w,h],format:'rgba8unorm',
            usage:GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING});
          this.bind = this.device.createBindGroup({layout:this.pipeline.getBindGroupLayout(0),
            entries:[{binding:0,resource:this.texture.createView()},{binding:1,resource:this.sampler}]});
          this.resize();
          this.changed('WebGPU',w,h);
        }
        this.device.queue.writeTexture({texture:this.texture},pixels,{bytesPerRow:4*w},[w,h]);
        this.draw();
      } catch { this.fallback(); }
    }
    // writeTexture and putImageData consume their input synchronously.
    // Keep only the newest frame for recovery from GPU context loss.
    return previous?.pixels;
  }
  fallback() {
    if (this.closed) return;
    if (!this.software) {
      this.software = true;
      this.release();
    }
    if (!this.last) return;
    const {w,h,pixels} = this.last;
    if (!this.paint || this.canvas.width!==w || this.canvas.height!==h) {
      this.canvas.width=w; this.canvas.height=h;
      this.paint=this.canvas.getContext('2d',{alpha:false});
      this.changed('Canvas',w,h);
    }
    this.paint.putImageData(new ImageData(new Uint8ClampedArray(pixels),w,h),0,0);
  }
  release() {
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
