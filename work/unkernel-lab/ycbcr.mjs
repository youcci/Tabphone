// SPDX-License-Identifier: GPL-3.0-or-later
// RGFX two-plane Metal Y'CbCr pixel formats: 500/520 (8-bit 4:2:0),
// 502/522 (8-bit 4:2:2), 503/523 (8-bit 4:4:4), 505/525 (10-bit 4:2:0),
// 506/526 (10-bit 4:2:2), 507/527 (10-bit 4:4:4). Coefficients and
// reconstruction follow the measurements in steelbrain/metal2vulkan ea3ae5c,
// module crates/metal2vulkan/src/bind/ycbcr_convert.rs (GPL-2.0-or-later).
import {check,u32,u64} from '../app/metal-wire.mjs';

// Each row contains the signed Cb and Cr contributions to R,G,B. Matrix
// indices in the IOSurface protocol are 1 (601), 2 (709) and 3 (2020).
const weights=[
  [[-9,-3218,16591,13123,-6686,9],[-1,-1753,17373,14743,-4383,1],[0,-1540,17614,13806,-5349,-1]],
  [[-8,-2816,14518,11483,-5850,8],[-1,-1534,15201,12900,-3835,1],[0,-1348,15412,12080,-4680,-1]]
];

// Supported Apple Metal two-plane Y'CbCr / bi-planar RGB-sampled formats and
// their CoreVideo FourCCs (500..510 linear, 520..530 sRGB, 540..545 RGB8/10 2P).
const formats=new Map([
  [500,{subX:1,subY:1,deep:false,packed:false,srgb:false,video:0x34323076,full:0x34323066,tag:'420'}],
  [502,{subX:1,subY:0,deep:false,packed:false,srgb:false,video:0x34323276,full:0x34323266,tag:'422'}],
  [503,{subX:0,subY:0,deep:false,packed:false,srgb:false,video:0x34343476,full:0x34343466,tag:'444'}],
  [505,{subX:1,subY:1,deep:true,packed:false,srgb:false,video:0x78343230,full:0x78663230,tag:'x420'}],
  [506,{subX:1,subY:0,deep:true,packed:false,srgb:false,video:0x78343232,full:0x78663232,tag:'x422'}],
  [507,{subX:0,subY:0,deep:true,packed:false,srgb:false,video:0x78343434,full:0x78663434,tag:'x444'}],
  [508,{subX:1,subY:1,deep:true,packed:true,srgb:false,video:0x70343230,full:0x70663230,tag:'p420'}],
  [509,{subX:1,subY:0,deep:true,packed:true,srgb:false,video:0x70343232,full:0x70663232,tag:'p422'}],
  [510,{subX:0,subY:0,deep:true,packed:true,srgb:false,video:0x70343434,full:0x70663434,tag:'p444'}],
  [520,{subX:1,subY:1,deep:false,packed:false,srgb:true,video:0x34323076,full:0x34323066,tag:'420s'}],
  [522,{subX:1,subY:0,deep:false,packed:false,srgb:true,video:0x34323276,full:0x34323266,tag:'422s'}],
  [523,{subX:0,subY:0,deep:false,packed:false,srgb:true,video:0x34343476,full:0x34343466,tag:'444s'}],
  [525,{subX:1,subY:1,deep:true,packed:false,srgb:true,video:0x78343230,full:0x78663230,tag:'x420s'}],
  [526,{subX:1,subY:0,deep:true,packed:false,srgb:true,video:0x78343232,full:0x78663232,tag:'x422s'}],
  [527,{subX:0,subY:0,deep:true,packed:false,srgb:true,video:0x78343434,full:0x78663434,tag:'x444s'}],
  [528,{subX:1,subY:1,deep:true,packed:true,srgb:true,video:0x70343230,full:0x70663230,tag:'p420s'}],
  [529,{subX:1,subY:0,deep:true,packed:true,srgb:true,video:0x70343232,full:0x70663232,tag:'p422s'}],
  [530,{subX:0,subY:0,deep:true,packed:true,srgb:true,video:0x70343434,full:0x70663434,tag:'p444s'}],
  [540,{subX:1,subY:1,deep:false,packed:false,srgb:false,codes:true,video:0x34323076,full:0x34323066,tag:'rgb420'}],
  [541,{subX:1,subY:0,deep:false,packed:false,srgb:false,codes:true,video:0x34323276,full:0x34323266,tag:'rgb422'}],
  [542,{subX:0,subY:0,deep:false,packed:false,srgb:false,codes:true,video:0x34343476,full:0x34343466,extra:[0x5f524234],tag:'rgb444'}],
  [543,{subX:1,subY:1,deep:true,packed:false,srgb:false,codes:true,video:0x78343230,full:0x78663230,tag:'rgb10_420'}],
  [544,{subX:1,subY:0,deep:true,packed:false,srgb:false,codes:true,video:0x78343232,full:0x78663232,tag:'rgb10_422'}],
  [545,{subX:0,subY:0,deep:true,packed:false,srgb:false,codes:true,video:0x78343434,full:0x78663434,tag:'rgb10_444'}]
]);

export function isYCbCrFormat(format){
  return formats.has(format);
}

export function planeLayout(v,bytes,maxDim=8192){
  const pixelFormat=v.byteLength>=68?u32(v,64):0;
  const spec=formats.get(pixelFormat);
  check(v.byteLength===160&&!!spec&&u32(v,68)===2&&u32(v,80)===1&&
    u32(v,84)===1&&u32(v,88)===1&&u32(v,92)===1,'YCbCr descriptor');
  const width=u32(v,72),height=u32(v,76),kind=u32(v,120);
  const limit=Math.min(8192,maxDim);
  check(width&&height&&width<=limit&&height<=limit&&u32(v,56)&&!u32(v,60)&&
    u32(v,124)===2&&u32(v,128)===width&&u32(v,132)===height&&!u32(v,156),
    'YCbCr surface facts');
  const full=kind===spec.full||!!spec.extra?.includes(kind),matrix=u32(v,152);
  check((full||kind===spec.video)&&matrix<=6,'YCbCr range or matrix '+kind+'/'+matrix);
  // Metal buffers have a final padded word. Only active bytes are
  // requested from the guest. Keep the two intervals separate so a
  // large unused gap between planes never becomes an upload.
  // Packed 10-bit (_PACKED: 508..510, 528..530) packs 3 10-bit codes into
  // each little-endian 32-bit word at bits 0, 10 and 20 (ceil(samples / 3) * 4).
  const rowBytesFor=samples=>spec.packed?Math.ceil(samples/3)*4:samples*(spec.deep?2:1);
  const plane=(start,pitch,row,rows)=>{
    check(pitch>=row&&pitch<=0xffffffff&&start<bytes&&start+(rows-1)*pitch+row<=bytes,'YCbCr plane extent');
    const offset=start-start%4,end=start+(rows-1)*pitch+row;
    return {start,pitch,offset,end,size:Math.ceil((end-offset)/4)*4};
  };
  const cw=spec.subX?Math.ceil(width/2):width;
  const ch=spec.subY?Math.ceil(height/2):height;
  const y=plane(u64(v,40),u64(v,48),rowBytesFor(width),height);
  const uv=plane(u64(v,136),u64(v,144),rowBytesFor(2*cw),ch);
  check(y.end<=uv.start||uv.end<=y.start,'overlapping YCbCr planes');
  // Matrices 4 (SMPTE 240M), 5 (DCI-P3), 6 (P3-D65) use BT.709 Y'CbCr weights.
  const matrixIdx=matrix<=3?(matrix||1)-1:1;
  const [br,bg,bb,rr,rg,rb]=weights[+full][matrixIdx];
  const flags=(spec.subX?1:0)|(spec.subY?2:0)|(spec.deep?4:0)|(spec.srgb?8:0)|(spec.packed?16:0)|(spec.codes?32:0);
  return {pixelFormat,tag:spec.tag,width,height,y,uv,full,matrix,subX:spec.subX,subY:spec.subY,deep:spec.deep,packed:spec.packed,srgb:spec.srgb,codes:!!spec.codes,
    params:[y.start-y.offset,y.pitch,y.size+uv.start-uv.offset,uv.pitch,br,bg,bb,+full,rr,rg,rb,flags]};
}

export function makeYCbCr(cmd,id,v){
  const buffer=u64(v,32),owner=cmd.objects.get(buffer);
  check(owner?.kind==='buffer','YCbCr buffer');
  const ycbcr=planeLayout(v,owner.size,cmd.gpu.limits?.maxTextureDimension2D??8192);
  const {pixelFormat,tag,width,height,full,matrix}=ycbcr;
  const format='rgba16float',size=width*height*8;
  check(cmd.allocated+size<=cmd.capacity,'YCbCr texture memory limit');
  const usage=GPUTextureUsage.COPY_SRC|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING|
    (ycbcr.codes?GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_DST:0);
  const handle=cmd.gpu.createTexture({label:'Guest '+tag,format,usage,size:[width,height]});
  cmd.objects.set(id,{kind:'texture',size,type:2,slices:1,baseSlice:0,baseMip:0,allocation:{refs:1,format},
    handle,width,height,depth:1,format,bpp:8,linear:{id:buffer},mips:1,samples:1,glass:true,ycbcr});
  cmd.allocated+=size;
  cmd.log('IOSurface '+pixelFormat+' '+width+'x'+height+' '+tag+(full?'f':'v')+' matrix '+matrix);
}

// Expand at texel centres. A later linear sampler filters converted
// colors. Sampling two planes independently can differ at sharp edges.
const program=`
struct Params { plane: vec4u, cb: vec4i, cr: vec4i }
@group(0) @binding(0) var<storage,read> words:array<u32>;
@group(0) @binding(1) var result:texture_storage_2d<rgba16float,write>;
@group(0) @binding(2) var<uniform> cfg:Params;
fn u8at(addr:u32)->i32{
  return i32((words[addr>>2u] >> ((addr&3u)*8u))&255u);
}
fn u10at(addr:u32)->i32{
  let lo=u8at(addr);
  let hi=u8at(addr+1u);
  return ((hi<<8)|lo)>>6;
}
fn u10packed(rowBase:u32, sample:u32)->i32{
  let wordIdx=sample/3u;
  let lane=sample-wordIdx*3u;
  let addr=rowBase+wordIdx*4u;
  let b0=u32(u8at(addr));
  let b1=u32(u8at(addr+1u));
  let b2=u32(u8at(addr+2u));
  let b3=u32(u8at(addr+3u));
  let w=b0|(b1<<8u)|(b2<<16u)|(b3<<24u);
  return i32((w>>(lane*10u))&1023u);
}
fn chroma(p:vec2u, deep:bool, packed:bool)->vec2i{
  if(packed){
    let rowBase=cfg.plane.z+p.y*cfg.plane.w;
    return vec2i(u10packed(rowBase,2u*p.x),u10packed(rowBase,2u*p.x+1u));
  }
  if(deep){
    let addr=cfg.plane.z+p.y*cfg.plane.w+4u*p.x;
    return vec2i(u10at(addr),u10at(addr+2u));
  }
  let addr=cfg.plane.z+p.y*cfg.plane.w+2u*p.x;
  return vec2i(u8at(addr),u8at(addr+1u));
}
fn srgbToLinear(v:vec3f)->vec3f{
  return select(v/12.92,pow((v+vec3f(0.055))/1.055,vec3f(2.4)),v>vec3f(0.04045));
}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let flags=cfg.cr.w;
  let subX=(flags&1)!=0;
  let subY=(flags&2)!=0;
  let deep=(flags&4)!=0;
  let srgb=(flags&8)!=0;
  let packed=(flags&16)!=0;
  let codes=(flags&32)!=0;
  var c:vec2i;
  if(subX&&subY){
    let p=id.xy/2u;
    let shift=vec2i(id.xy%2u)*2-vec2i(1);
    let q=vec2u(clamp(vec2i(p)+shift,vec2i(0),vec2i((dims-1u)/2u)));
    c=(chroma(p,deep,packed)*9+(chroma(vec2u(p.x,q.y),deep,packed)+chroma(vec2u(q.x,p.y),deep,packed))*3+chroma(q,deep,packed)+vec2i(8))/16;
  }else if(subX){
    let px=id.x/2u;
    let shiftX=i32(id.x%2u)*2-1;
    let qx=u32(clamp(i32(px)+shiftX,0,i32((dims.x-1u)/2u)));
    c=(chroma(vec2u(px,id.y),deep,packed)*3+chroma(vec2u(qx,id.y),deep,packed)+vec2i(2))/4;
  }else{
    c=chroma(id.xy,deep,packed);
  }
  var yRaw:i32;
  if(packed){
    yRaw=u10packed(cfg.plane.x+id.y*cfg.plane.y,id.x);
  }else if(deep){
    yRaw=u10at(cfg.plane.x+id.y*cfg.plane.y+2u*id.x);
  }else{
    yRaw=u8at(cfg.plane.x+id.y*cfg.plane.y+id.x);
  }
  if(codes){
    // Apple RGB8/RGB10_*_2P (540..545): raw filtered codes as R=Cr, G=Y, B=Cb, A=1.
    let denom=select(255.0,1023.0,deep);
    textureStore(result,id.xy,vec4f(f32(c.y)/denom,f32(yRaw)/denom,f32(c.x)/denom,1.0));
    return;
  }
  let delta=select((c-vec2i(128))*4,c-vec2i(512),deep);
  var luma:i32;
  if(deep){
    luma=select(9576*(yRaw-64),256*((32768*yRaw+511)/1023),cfg.cb.w!=0);
  }else{
    luma=select(9576*(yRaw*4-64),256*((32768*yRaw+127)/255),cfg.cb.w!=0);
  }
  let t=vec3i(luma+2048)+delta.x*cfg.cb.xyz+delta.y*cfg.cr.xyz;
  let rgb=clamp(t>>vec3u(12),vec3i(0),vec3i(2048));
  let lin=vec3f(rgb)/2048.0;
  textureStore(result,id.xy,vec4f(select(lin,srgbToLinear(lin),srgb),1.0));
}`;

// Pack rgba16float (R=Cr, G=Y, B=Cb) back into two-plane 8-bit 4:4:4 (format 542 / _RB4).
// Each invocation writes one distinct u32 word in plane 0 or plane 1, preserving padding bytes.
const packProgram=`
struct PackParams { p0: u32, pitch0: u32, yWords: u32, p1: u32, pitch1: u32, uvWords: u32, pad0: u32, pad1: u32 }
@group(0) @binding(0) var srcTex:texture_2d<f32>;
@group(0) @binding(1) var<storage,read_write> words:array<u32>;
@group(0) @binding(2) var<uniform> cfg:PackParams;
fn quant8(v:f32)->u32{
  return u32(clamp(round(v*255.0),0.0,255.0));
}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3u){
  let wIdx=id.x;
  let total=cfg.yWords+cfg.uvWords;
  if(wIdx>=total){return;}
  let dims=textureDimensions(srcTex);
  var outWord=words[wIdx];
  if(wIdx<cfg.yWords){
    let base=wIdx*4u;
    for(var k=0u;k<4u;k++){
      let b=base+k;
      if(b>=cfg.p0){
        let rel=b-cfg.p0;
        let row=rel/cfg.pitch0;
        let col=rel-row*cfg.pitch0;
        if(row<dims.y&&col<dims.x){
          let g=quant8(textureLoad(srcTex,vec2u(col,row),0).g);
          let shift=k*8u;
          outWord=(outWord&~(255u<<shift))|(g<<shift);
        }
      }
    }
  }else{
    let base=(wIdx-cfg.yWords)*4u;
    for(var k=0u;k<4u;k++){
      let b=base+k;
      if(b>=cfg.p1){
        let rel=b-cfg.p1;
        let row=rel/cfg.pitch1;
        let colB=rel-row*cfg.pitch1;
        let x=colB>>1u;
        if(row<dims.y&&x<dims.x){
          let px=textureLoad(srcTex,vec2u(x,row),0);
          let v=select(px.b,px.r,(colB&1u)!=0u);
          let shift=k*8u;
          outWord=(outWord&~(255u<<shift))|(quant8(v)<<shift);
        }
      }
    }
  }
  words[wIdx]=outWord;
}`;

export function prewarmYCbCr(gpu,owner){
  if(!gpu?.createComputePipelineAsync||owner.ycbcrPipeline)return;
  try{
    const module=gpu.createShaderModule({code:program});
    gpu.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}})
      .then(p=>{owner.ycbcrPipeline??=p;})
      .catch(()=>{});
  }catch{}
}

export function syncYCbCr(cmd,t,write,get,encoder,scratch,reserve){
  if(write===null)return;
  const info=t?.ycbcr;
  if(write){
    check(!!info?.codes&&!info.subX&&!info.subY&&!info.deep&&!info.packed,'YCbCr textures are read-only');
  }else{
    check(!write,'YCbCr textures are read-only');
  }
  const {gpu}=cmd,{y,uv,params}=info;
  const size=y.size+uv.size;
  check(size<=gpu.limits.maxStorageBufferBindingSize,'YCbCr storage limit');
  // Copy in encoder order so earlier GPU writes and subsequent reuse of
  // the same resource ID see current bytes, including shared buffers.
  const owner=cmd.memory?.device??cmd;
  const stageUsage=GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|(write?GPUBufferUsage.COPY_SRC:0);
  if(!scratch.ycbcr||scratch.ycbcr.size<size||(write&&!(scratch.ycbcr.usage&GPUBufferUsage.COPY_SRC))){
    reserve(size);
    scratch.ycbcr=gpu.createBuffer({size,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC});
    scratch.push(scratch.ycbcr);
  }
  const stage=scratch.ycbcr;
  if(write){
    const yBuf=get(t.linear.id,y.start,y.end-y.start,true,true);
    const uvBuf=get(t.linear.id,uv.start,uv.end-uv.start,true,true);
    encoder.copyBufferToBuffer(yBuf,y.offset,stage,0,y.size);
    encoder.copyBufferToBuffer(uvBuf,uv.offset,stage,y.size,uv.size);
    const pipeline=owner.ycbcrPackPipeline??=cmd.ycbcrPackPipeline??=gpu.createComputePipeline({layout:'auto',
      compute:{module:gpu.createShaderModule({code:packProgram}),entryPoint:'main'}});
    reserve(32);
    const config=gpu.createBuffer({size:32,usage:GPUBufferUsage.UNIFORM,mappedAtCreation:true});
    scratch.push(config);
    const yWords=y.size>>>2,uvWords=uv.size>>>2;
    new Uint32Array(config.getMappedRange()).set([y.start-y.offset,y.pitch,yWords,uv.start-uv.offset,uv.pitch,uvWords,0,0]);
    config.unmap();
    const group=gpu.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
      {binding:0,resource:t.handle.createView()},{binding:1,resource:{buffer:stage,size}},
      {binding:2,resource:{buffer:config}}]});
    const pass=encoder.beginComputePass();
    pass.setPipeline(pipeline);pass.setBindGroup(0,group);
    pass.dispatchWorkgroups(Math.ceil((yWords+uvWords)/64));
    pass.end();
    encoder.copyBufferToBuffer(stage,0,yBuf,y.offset,y.size);
    encoder.copyBufferToBuffer(stage,y.size,uvBuf,uv.offset,uv.size);
    return;
  }
  const pipeline=owner.ycbcrPipeline??=cmd.ycbcrPipeline??=gpu.createComputePipeline({layout:'auto',
    compute:{module:gpu.createShaderModule({code:program}),entryPoint:'main'}});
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
