import {CONTROL,OFF,REQUEST,DONE,MAX_PIXELS} from '../Vetro/web/node/blend.mjs';

// vImage premultiplied source-over, alpha in byte 3. Integer arithmetic
// preserves guest rounding and saturation for every possible input byte.
export const blendShader=`
@group(0) @binding(0) var<storage, read> pair: array<u32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;
@compute @workgroup_size(128)
fn over(@builtin(global_invocation_id) id: vec3u) {
  let n = arrayLength(&dst);
  if (id.x >= n) { return; }
  let f = pair[id.x];
  let b = pair[id.x + n];
  let shift = vec4u(0, 8, 16, 24);
  let fg = (vec4u(f) >> shift) & vec4u(255);
  let bg = (vec4u(b) >> shift) & vec4u(255);
  let attenuated = ((bg * fg.w + vec4u(128)) * 257u) >> vec4u(16);
  let c = min(vec4u(255), fg + (bg - attenuated));
  dst[id.x] = c.x | (c.y << 8u) | (c.z << 16u) | (c.w << 24u);
}
// Planar binary16 to binary32. Form the output bits directly, so no
// optional shader-f16 feature or GPU denormal mode is required.
@compute @workgroup_size(128)
fn expand(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&dst)) { return; }
  let h = (pair[id.x / 2u] >> ((id.x & 1u) * 16u)) & 65535u;
  let sign = (h & 32768u) << 16u;
  let normal = ((h & 32767u) << 13u) + 0x38000000u;
  let small = bitcast<u32>(f32(h & 1023u) * (1.0 / 16777216.0));
  dst[id.x] = sign | select(normal, small, (h & 0x7c00u) == 0u);
}`;

export class BlendQueue {
  constructor(device,slots,onComplete){
    this.device=device;
    this.onComplete=onComplete;
    this.channels=slots.map(slot=>({slot,control:new Int32Array(slot,0,CONTROL/4)}));
  }
  async start(){
    const d=this.device;
    try{
      const module=d.createShaderModule({code:blendShader,label:'vImage source over'});
      this.pipelines=await Promise.all(['over','expand'].map(entryPoint=>
        d.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint}})));
      if(this.closed)return;
      for(const channel of this.channels)this.listen(channel).catch(()=>this.close());
    }catch{this.close();}
  }
  async listen(c){
    const {control,slot}=c;
    while(!this.closed){
      const state=Atomics.load(control,0);
      if(state===OFF)break;
      if(state!==REQUEST){
        const wait=Atomics.waitAsync(control,0,state);
        if(wait.async)await wait.value;
        continue;
      }
      const n=Atomics.load(control,1);
      const start=performance.now();
      if(n<1||n>MAX_PIXELS)throw Error('Invalid vImage extent');
      const op=Atomics.load(control,2);
      const pair=new Uint8Array(slot,CONTROL,op?4*n:8*n);
      await this.run(c,pair,n,op);
      if(Atomics.compareExchange(control,0,REQUEST,DONE)===REQUEST){
        Atomics.notify(control,0);
        this.onComplete?.(n,performance.now()-start,op);
      }
    }
  }
  // Reuse storage between calls. Limit bindings to the exact number of
  // pixels so the shader handles row tails and non-workgroup multiples.
  async run(c,pair,n,op){
    const pipeline=this.pipelines[op];
    const srcSize=op?4*Math.ceil(n/2):8*n;
    const d=this.device, bytes=n*4;
    d.pushErrorScope('validation');
    let ready;
    try{
      if(!c.capacity||c.capacity<bytes){
        this.release(c);
        const size=c.capacity=2**Math.ceil(Math.log2(bytes));
        const u=GPUBufferUsage;
        c.src=d.createBuffer({size:2*size,usage:u.STORAGE|u.COPY_DST});
        c.dst=d.createBuffer({size,usage:u.STORAGE|u.COPY_SRC});
        c.read=d.createBuffer({size,usage:u.COPY_DST|u.MAP_READ});
      }
      if(c.bound!==bytes||c.op!==op){
        c.op=op;
        c.bind=d.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
          {binding:0,resource:{buffer:c.src,size:srcSize}},
          {binding:1,resource:{buffer:c.dst,size:bytes}}
        ]});
        c.bound=bytes;
      }
      d.queue.writeBuffer(c.src,0,pair,0,srcSize);
      const encoder=d.createCommandEncoder();
      const pass=encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0,c.bind);
      pass.dispatchWorkgroups(Math.ceil(n/128));
      pass.end();
      encoder.copyBufferToBuffer(c.dst,0,c.read,0,bytes);
      d.queue.submit([encoder.finish()]);
      ready=c.read.mapAsync(GPUMapMode.READ,0,bytes);
    }finally{
      const error=d.popErrorScope();
      const [failure]=await Promise.all([error,ready]);
      if(failure)throw failure;
    }
    try{
      if(!this.closed)pair.set(new Uint8Array(c.read.getMappedRange(0,bytes)));
    }finally{c.read.unmap();}
  }
  release(c){
    c.src?.destroy();c.dst?.destroy();c.read?.destroy();
    c.bound=0;c.capacity=0;
  }
  close(){
    if(this.closed)return;
    this.closed=true;
    for(const c of this.channels){
      Atomics.store(c.control,0,OFF);
      Atomics.notify(c.control,0);
      this.release(c);
    }
  }
}
