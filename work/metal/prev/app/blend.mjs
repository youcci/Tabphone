import {mergeShader} from './merge.mjs';
import {lumaShader} from './luma.mjs';
export {mergeShader,lumaShader};
import {halfSpanShader} from './half-span.mjs';
import {tintShader} from './tint.mjs';
export {tintShader};
import {colorShader} from './color.mjs';
export {colorShader};
import {CONTROL,OFF,REQUEST,DONE,sizes,MASK,SAMPLE,MATRIX,TINT,SAMPLE_HALF,MERGE_TABLE,LUMA_TABLE,MATERIAL,disabledBit} from '../Vetro/web/node/blend.mjs';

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
}

// QuartzCore applies SQRDMULH vertically, then horizontally. A single
// bilinear texture fetch would round only once and has different ties.
fn channels(p:u32)->vec4i{
  return vec4i((vec4u(p)>>vec4u(0,8,16,24)) & vec4u(255));
}
fn lerp8(a:vec4i,b:vec4i,w:i32)->vec4i{
  return a+(((b-a)*w+vec4i(128))>>vec4u(8));
}
@compute @workgroup_size(128)
fn resample(@builtin(global_invocation_id) id: vec3u) {
  if(id.x>=arrayLength(&dst)){return;}
  let j=id.x*5u;
  let frac=pair[j+4u];
  let fy=i32(frac>>8u);
  let l=lerp8(channels(pair[j]),channels(pair[j+2u]),fy);
  let r=lerp8(channels(pair[j+1u]),channels(pair[j+3u]),fy);
  let out=vec4u(lerp8(l,r,i32(frac&255u)));
  dst[id.x]=out.x|(out.y<<8u)|(out.z<<16u)|(out.w<<24u);
}

// Only finite f32 inputs in the finite half range reach this kernel.
// Round once to nearest, ties to even, including at the subnormal boundary.
fn halfBits(v:u32)->u32{
  let sign=(v>>16u)&32768u;
  let x=v&0x7fffffffu;
  let e=x>>23u;
  if(e<102u){return sign;}
  if(e>112u){return sign|((x-0x38000000u+4095u+((x>>13u)&1u))>>13u);}
  let m=(x&0x7fffffu)|0x800000u;
  let k=126u-e;
  return sign|((m+((1u<<(k-1u))-1u)+((m>>k)&1u))>>k);
}
@compute @workgroup_size(128)
fn compress(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=arrayLength(&dst)){return;}
  let i=id.x*2u;
  dst[id.x]=halfBits(pair[i])|(halfBits(pair[i+1u])<<16u);
}`;

export class BlendQueue {
  constructor(device,slots,onComplete,onMaterial){
    this.onMaterial=onMaterial;
    this.device=device;
    this.onComplete=onComplete;
    this.channels=slots.map(slot=>({slot,control:new Int32Array(slot,0,CONTROL/4)}));
  }
  async start(){
    const d=this.device;
    try{
      const module=d.createShaderModule({code:blendShader,label:'QuartzCore and vImage'});
      this.pipelines=await Promise.all(['over','expand','resample','compress'].map(entryPoint=>
        d.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint}})));
      // Build the optional kernels concurrently. A failed operation
      // falls back independently of the other pipelines.
      await Promise.all([
        [LUMA_TABLE,lumaShader,'lumaTable','QuartzCore luma blend weights'],
        [MERGE_TABLE,mergeShader,'mergeTable','QuartzCore distance and normal table'],
        [MATRIX,colorShader,'matrix','RenderBox color matrix'],
        [TINT,tintShader,'tint','QuartzCore BGRA8 color transform'],
        [SAMPLE_HALF,halfSpanShader,'sampleHalf','QuartzCore half-float sampling']
      ].map(async([op,code,entryPoint,label])=>{
        try{
          const module=d.createShaderModule({code,label});
          this.pipelines[op]=await d.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint}});
        }catch{this.pipelines[op]=null;}
      }));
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
      const op=Atomics.load(control,2);
      const dims=sizes(op,n);
      if(!dims)throw Error('Invalid graphics job');
      if(op===MATERIAL){
        // Submit while the requesting ARM core is still at the renderer
        // decision. An optional effect must never strand a waiting core.
        const kind=new DataView(slot,CONTROL,4).getUint32(0,true);
        try{
          if(kind>=1&&kind<=5)this.onMaterial?.(kind);
        }catch(error){console.warn('Material skipped',error.message);}
        if(Atomics.compareExchange(control,0,REQUEST,DONE)===REQUEST)Atomics.notify(control,0);
        continue;
      }
      if(disabledBit(op)&&!this.pipelines[op]){
        Atomics.or(control,3,disabledBit(op));
        if(Atomics.compareExchange(control,0,REQUEST,DONE)===REQUEST)Atomics.notify(control,0);
        continue;
      }
      const pair=new Uint8Array(slot,CONTROL,Math.max(dims.input,dims.output));
      await this.run(c,pair,n,op,Math.ceil(dims.input/4)*4);
      if(Atomics.compareExchange(control,0,REQUEST,DONE)===REQUEST){
        Atomics.notify(control,0);
        this.onComplete?.(n,performance.now()-start,op);
      }
    }
  }
  // Reuse storage between calls. Limit bindings to the exact number of
  // pixels so the shader handles row tails and non-workgroup multiples.
  async run(c,pair,n,op,srcSize){
    const pipeline=this.pipelines[op===MASK?SAMPLE:op];
    const d=this.device, bytes=sizes(op,n).output;
    d.pushErrorScope('validation');
    let ready;
    try{
      const need=Math.max(bytes,srcSize/2);
      if(!c.capacity||c.capacity<need){
        this.release(c);
        const size=c.capacity=2**Math.ceil(Math.log2(need));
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
