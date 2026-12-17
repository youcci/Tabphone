// SPDX-License-Identifier: GPL-3.0-or-later
// RGFX two-plane Metal pixel format 500. Coefficients and reconstruction
// follow the measurements in steelbrain/metal2vulkan ea3ae5c, module
// crates/metal2vulkan/src/bind/ycbcr_convert.rs (GPL-2.0-or-later).
import {check,u32,u64} from '../app/metal-wire.mjs';

// Each row contains the signed Cb and Cr contributions to R,G,B. Matrix
// indices in the IOSurface protocol are 1 (601), 2 (709) and 3 (2020).
const weights=[
  [[-9,-3218,16591,13123,-6686,9],[-1,-1753,17373,14743,-4383,1],[0,-1540,17614,13806,-5349,-1]],
  [[-8,-2816,14518,11483,-5850,8],[-1,-1534,15201,12900,-3835,1],[0,-1348,15412,12080,-4680,-1]]
];

export function planeLayout(v,bytes){
  check(v.byteLength===160&&u32(v,64)===500&&u32(v,68)===2&&u32(v,80)===1&&
    u32(v,84)===1&&u32(v,88)===1&&u32(v,92)===1,'YCbCr descriptor');
  const width=u32(v,72),height=u32(v,76),kind=u32(v,120);
  check(width&&height&&width<=4096&&height<=4096&&u32(v,56)&&!u32(v,60)&&
    u32(v,124)===2&&u32(v,128)===width&&u32(v,132)===height&&!u32(v,156),'YCbCr surface facts');
  const full=kind===0x34323066,matrix=u32(v,152);
  check((full||kind===0x34323076)&&matrix<=3,'YCbCr range or matrix '+kind+'/'+matrix);
  // Metal buffers have a final padded word. Only active bytes are
  // requested from the guest. Keep the two intervals separate so a
  // large unused gap between planes never becomes an upload.
  const plane=(start,pitch,row,rows)=>{
    check(pitch>=row&&pitch<=0xffffffff&&start<bytes&&start+(rows-1)*pitch+row<=bytes,'YCbCr plane extent');
    const offset=start-start%4,end=start+(rows-1)*pitch+row;
    return {start,pitch,offset,end,size:Math.ceil((end-offset)/4)*4};
  };
  const y=plane(u64(v,40),u64(v,48),width,height);
  const uv=plane(u64(v,136),u64(v,144),2*Math.ceil(width/2),Math.ceil(height/2));
  check(y.end<=uv.start||uv.end<=y.start,'overlapping YCbCr planes');
  const [br,bg,bb,rr,rg,rb]=weights[+full][(matrix||1)-1];
  return {width,height,y,uv,full,matrix,params:[y.start-y.offset,y.pitch,y.size+uv.start-uv.offset,
    uv.pitch,br,bg,bb,+full,rr,rg,rb,0]};
}

export function makeYCbCr(cmd,id,v){
  const buffer=u64(v,32),owner=cmd.objects.get(buffer);
  check(owner?.kind==='buffer','YCbCr buffer');
  const ycbcr=planeLayout(v,owner.size);
  const {width,height,full,matrix}=ycbcr;
  const format='rgba16float',size=width*height*8;
  check(cmd.allocated+size<=cmd.capacity,'YCbCr texture memory limit');
  const usage=GPUTextureUsage.COPY_SRC|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING;
  const handle=cmd.gpu.createTexture({label:'Guest 420',format,usage,size:[width,height]});
  cmd.objects.set(id,{kind:'texture',size,type:2,slices:1,baseSlice:0,baseMip:0,allocation:{refs:1,format},
    handle,width,height,depth:1,format,bpp:8,linear:{id:buffer},mips:1,samples:1,glass:true,ycbcr});
  cmd.allocated+=size;
  cmd.log('IOSurface 500 '+width+'x'+height+' '+(full?'420f':'420v')+' matrix '+matrix);
}

// Expand at texel centres. A later linear sampler filters converted
// colors. Sampling two planes independently can differ at sharp edges.
const program=`
struct Params { plane: vec4u, cb: vec4i, cr: vec4i }
@group(0) @binding(0) var<storage,read> words:array<u32>;
@group(0) @binding(1) var result:texture_storage_2d<rgba16float,write>;
@group(0) @binding(2) var<uniform> cfg:Params;
fn code(addr:u32)->i32{
  return i32((words[addr>>2u] >> ((addr&3u)*8u))&255u);
}
fn chroma(p:vec2u)->vec2i{
  let addr=cfg.plane.z+p.y*cfg.plane.w+2u*p.x;
  return vec2i(code(addr),code(addr+1u));
}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let p=id.xy/2u;
  let shift=vec2i(id.xy%2u)*2-vec2i(1);
  let q=vec2u(clamp(vec2i(p)+shift,vec2i(0),vec2i((dims-1u)/2u)));
  let c=chroma(p)*9+(chroma(vec2u(p.x,q.y))+chroma(vec2u(q.x,p.y)))*3+chroma(q);
  let delta=((c+vec2i(8))/16-vec2i(128))*4;
  let y=code(cfg.plane.x+id.y*cfg.plane.y+id.x);
  let luma=select(9576*(y*4-64),256*((32768*y+127)/255),cfg.cb.w!=0);
  let t=vec3i(luma+2048)+delta.x*cfg.cb.xyz+delta.y*cfg.cr.xyz;
  let rgb=clamp(t>>vec3u(12),vec3i(0),vec3i(2048));
  textureStore(result,id.xy,vec4f(vec3f(rgb)/2048.0,1.0));
}`;

export function syncYCbCr(cmd,t,write,get,encoder,scratch,reserve){
  check(!write,'YCbCr textures are read-only');
  const {gpu}=cmd,{y,uv,params}=t.ycbcr;
  const size=y.size+uv.size;
  check(size<=gpu.limits.maxStorageBufferBindingSize,'YCbCr storage limit');
  // Copy in encoder order so earlier GPU writes and subsequent reuse of
  // the same resource ID see current bytes, including shared buffers.
  const pipeline=cmd.ycbcrPipeline??=gpu.createComputePipeline({layout:'auto',
    compute:{module:gpu.createShaderModule({code:program}),entryPoint:'main'}});
  if(!scratch.ycbcr||scratch.ycbcr.size<size){
    reserve(size);
    scratch.ycbcr=gpu.createBuffer({size,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
    scratch.push(scratch.ycbcr);
  }
  const stage=scratch.ycbcr;
  for(const p of [y,uv]){
    const buffer=get(t.linear.id,p.start,p.end-p.start,false,true);
    encoder.copyBufferToBuffer(buffer,p.offset,stage,p===y?0:y.size,p.size);
  }
  reserve(48);
  const config=gpu.createBuffer({size:48,usage:GPUBufferUsage.UNIFORM,mappedAtCreation:true});
  scratch.push(config);
  new Int32Array(config.getMappedRange()).set(params);
  config.unmap();
  const group=gpu.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
    {binding:0,resource:{buffer:stage,size}},{binding:1,resource:t.handle.createView()},
    {binding:2,resource:{buffer:config}}]});
  const pass=encoder.beginComputePass();
  pass.setPipeline(pipeline);pass.setBindGroup(0,group);
  pass.dispatchWorkgroups(Math.ceil(t.width/8),Math.ceil(t.height/8));
  pass.end();
}
