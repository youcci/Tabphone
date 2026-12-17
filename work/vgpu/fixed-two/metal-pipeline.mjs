// The direct path binds the application's two textures and five constant
// buffer ranges. It has no dependency on the display or the shape scanner.
import {view,u32,u64,check} from './metal-wire.mjs';

const names=['glass_background_r_lpf','glass_background_minimal_lpf','glass_background_cr_lpf','glass_background_c_lpf'];
const vertex='variable_blur_vert_lpf';
const prelude=`
struct AirVertex {
  @builtin(position) position:vec4f,
  @location(0) uv:vec2f,
  @location(1) sdf:vec2f
}
@group(0) @binding(0) var<uniform> metalData:array<vec4u,29>;
@group(0) @binding(1) var sourceTexture:texture_2d<f32>;
@group(0) @binding(2) var sdfTexture:texture_2d<f32>;
@group(0) @binding(3) var linearFilter:sampler;
fn airSource(uv:vec2f,lod:f32)->vec4f {
  return textureSampleLevel(sourceTexture,linearFilter,uv,lod);
}
fn airSdf(uv:vec2f,unused:u32)->vec4f {
  return textureSampleLevel(sdfTexture,linearFilter,uv,0.0);
}
@vertex fn vs(@location(0) position:vec4f,@location(1) uv:vec2f,@location(2) sdf:vec2f)->AirVertex {
  return airVertex(position,uv,sdf);
}
@fragment fn fs(v:AirVertex)->@location(0) vec4f {
  let footprint=fwidth(airSdf(v.sdf,0u).x);
  return airGlass(v.position,v.uv,v.sdf,0u,footprint);
}
`;
const colorPrelude=textured=>`
struct AirVertex {
  @builtin(position) position:vec4f,
  @location(0) @interpolate(linear, center) color:vec4f,
  @location(1) @interpolate(linear, center) uv:vec2f
}
@group(0) @binding(0) var<uniform> metalData:array<vec4u,29>;
@group(0) @binding(1) var sourceTexture:texture_2d<f32>;
@group(0) @binding(2) var imageSampler:sampler;
@vertex fn vs(@location(0) p:vec4f,@location(1) uv:vec2f,@location(2) st:vec2f,@location(3) c:vec4f)->AirVertex {
  return airVertex(p,uv,st,quantizeToF16(c));
}
@fragment fn fs(v:AirVertex)->@location(0) vec4f {
  return ${textured?'airTextured(quantizeToF16(v.color),v.uv)':'airColor(quantizeToF16(v.color))'};
}
`;
// MTLPixelFormat raw values and byte widths. Only the four-channel
// normalized / float targets below are supported by the glass shader ABI.
const formats=new Map([
  [10,['r8unorm',1]],[13,['r8uint',1]],[14,['r8sint',1]],
  [23,['r16uint',2]],[24,['r16sint',2]],[25,['r16float',2]],
  [30,['rg8unorm',2]],[33,['rg8uint',2]],[34,['rg8sint',2]],
  [53,['r32uint',4]],[54,['r32sint',4]],[55,['r32float',4]],
  [63,['rg16uint',4]],[64,['rg16sint',4]],[65,['rg16float',4]],
  [70,['rgba8unorm',4]],[71,['rgba8unorm-srgb',4]],[80,['bgra8unorm',4]],
  [81,['bgra8unorm-srgb',4]],[90,['rgb10a2unorm',4]],[105,['rg32float',8]],
  [115,['rgba16float',8]],[125,['rgba32float',16]]
]);
const glassFormats=new Set([70,71,80,81,90,115]);
const vertexFormats=new Map([[9,'unorm8x4'],[25,'float16x2'],[27,'float16x4'],[29,'float32x2'],[30,'float32x3'],[31,'float32x4']]);
const set=(v,p,x)=>v.setUint32(p,x,true);
function event(type,seq,n){
  const bytes=new Uint8Array(n),v=view(bytes);
  set(v,0,type);set(v,4,n);v.setBigUint64(8,BigInt(seq),true);
  return bytes;
}
export function completion(seq,status){
  const bytes=event(256,seq,24);set(view(bytes),16,status);return bytes;
}

export async function uploadLibrary(cmd,op,id,bytes,seq){
  const v=view(bytes);
  if(op===531)return completion(seq,4); // no persistent shader cache
  const stream=op===530;
  const n=u64(v,stream?32:24),total=stream?u64(v,40):n,start=stream?u64(v,48):0;
  check(total>0&&total<=32<<20&&n>0&&n<=16<<20&&start+n<=total,'library span');
  let lib=cmd.objects.get(id);
  if(!start){
    check(!lib&&cmd.allocated+total<=64<<20,'library allocation');
    lib={kind:'library',size:total,bytes:new Uint8Array(total),next:0};
    cmd.allocated+=total;cmd.objects.set(id,lib);
  }
  check(lib?.kind==='library'&&lib.next===start&&lib.size===total,'library sequence');
  if(stream){
    lib.bytes.set(await cmd.memory.read(u64(v,24),n),start);
    await cmd.memory.write(u64(v,56),bytes.subarray(64,72));
  }else{
    check(bytes.length>=72+n,'inline library');lib.bytes.set(bytes.subarray(72,72+n));
  }
  lib.next+=n;
  if(lib.next===total){
    cmd.log('Guest library received ('+total+' bytes)');
    return completion(seq,0);
  }
}
function compile(api,lib,profile,constants=new Uint8Array()){
  const specialized=constants.length>0;
  check(lib?.kind==='library'&&lib.next===lib.size,'incomplete library');
  lib.entries??=new Map();
  if(!specialized&&lib.entries.has(profile))return lib.entries.get(profile);
  const ptr=api.reserve(lib.size+constants.length);
  check(ptr,'library memory');
  new Uint8Array(api.memory.buffer,ptr,lib.size).set(lib.bytes);
  if(specialized)new Uint8Array(api.memory.buffer,ptr+lib.size,constants.length).set(constants);
  const n=api.compile_with_constants(profile,constants.length);
  if(n<0&&n>=-80)throw Error('AIR '+profile+' '+new TextDecoder().decode(new Uint8Array(api.memory.buffer,api.result(),-n)));
  check(n>0&&n<=262144,'unsupported AIR program '+profile);
  const code=new TextDecoder().decode(new Uint8Array(api.memory.buffer,api.result(),n));
  const stage={code,textured:!!api.textured_stage()};
  if(!specialized)lib.entries.set(profile,stage);
  return stage;
}

// RGFX preserves Metal's enum values. Color and alpha equations are
// independent, and the Metal write-mask bits run in the opposite order.
export function colorTarget(v,format){
  const mask=u32(v,160);
  check(mask<=15,'color mask');
  const writeMask=(mask&1)*8+(mask&2)*2+(mask&4)/2+(mask&8)/8;
  if(!u32(v,132))return {format,writeMask};
  const factors=['zero','one','src','one-minus-src','src-alpha','one-minus-src-alpha',
    'dst','one-minus-dst','dst-alpha','one-minus-dst-alpha','src-alpha-saturated'];
  const component=at=>{
    const operation=['add','subtract','reverse-subtract','min','max'][u32(v,at+8)];
    check(operation,'blend operation');
    if(operation==='min'||operation==='max')return {operation,srcFactor:'one',dstFactor:'one'};
    const srcFactor=factors[u32(v,at)],dstFactor=factors[u32(v,at+4)];
    check(srcFactor&&dstFactor,'blend factors');
    return {operation,srcFactor,dstFactor};
  };
  return {format,writeMask,blend:{color:component(136),alpha:component(148)}};
}

export async function pipeline(cmd,id,bytes,seq){
  const reply=event(1026,seq,80),result=view(reply),v=view(bytes);
  result.setBigUint64(16,BigInt(id),true);
  const str=p=>{
    const a=u32(v,p),n=u32(v,p+4);
    check(a>=496&&n>0&&n<256&&a+n<=bytes.length,'function range');
    return new TextDecoder().decode(bytes.subarray(a,a+n)).replace(/\0$/,'');
  };
  let label="descriptor";
  try{
    const vs=str(40),fs=str(48),profile=names.indexOf(fs);
    label=(vs+' + '+fs).replace(/[^a-zA-Z0-9._ +]/g,'?').slice(0,84);
    const fixed=vs==='fixed_vert_lph_spc'&&fs==='fixed_frag_lph_cph';
    if(!fixed&&(vs!==vertex||profile<0)){
      cmd.log('Requested '+u32(v,68)+' vertex constants, '+u32(v,76)+' fragment constants, '+
        u32(v,92)+' attributes, '+u32(v,100)+' color slots');
      throw Error('unsupported function');
    }
    const target=u32(v,128);
    const format=glassFormats.has(target)&&formats.get(target)[0];
    const slots=u32(v,100);
    check(format&&u32(v,96)===1&&slots>=1&&slots<=8&&!u32(v,104)&&!u32(v,108)
      &&u32(v,112)===4,'pipeline state '+[96,100,104,108,112,128].map(p=>u32(v,p)).join('/'));
    // Unused descriptors can carry the other two framebuffer formats.
    // The specialized program must only export color zero.
    for(let i=1;i<slots;i++)check(!u32(v,160+40*i),'multiple color writes');
    const params=p=>{
      const at=u32(v,p),n=u32(v,p+4);
      if(!n)return new Uint8Array();
      check(fixed&&n<=128&&at>=496&&at+40*n<=bytes.length,'function constants');
      return bytes.subarray(at,at+40*n);
    };
    const bindings=[],buffers=[];
    const layoutOffset=u32(v,80),attributeOffset=u32(v,88);
    const count=fixed?4:3;
    check(u32(v,84)>0&&u32(v,84)<=count&&u32(v,92)===count,'vertex layout');
    for(let i=0;i<u32(v,84);i++){
      const p=layoutOffset+i*16,slot=u32(v,p),arrayStride=u32(v,p+4);
      check(slot<31&&arrayStride>0&&arrayStride<=2048&&u32(v,p+8)===1&&u32(v,p+12)===1,'vertex stride');
      bindings.push(slot);buffers.push({arrayStride,attributes:[]});
    }
    for(let i=0;i<count;i++){
      const p=attributeOffset+i*16,shaderLocation=u32(v,p),format=vertexFormats.get(u32(v,p+4));
      const b=buffers[bindings.indexOf(u32(v,p+12))];
      check(b&&shaderLocation<count&&format,'vertex format '+u32(v,p+4));
      b.attributes.push({shaderLocation,format,offset:u32(v,p+8)});
    }
    const color=colorTarget(v,format);
    const api=cmd.compiler;
    const vert=compile(api,cmd.objects.get(u64(v,24)),fixed?9:4,params(64));
    const frag=compile(api,cmd.objects.get(u64(v,32)),fixed?10:profile+5,params(72));
    const textured=frag.textured;
    check(textured===vert.textured,'mismatched stage varyings');
    const gpu=cmd.gpu;
    gpu.pushErrorScope('validation');
    let ready,error;
    try{
      const module=gpu.createShaderModule({label:'Guest QuartzCore',code:(fixed?colorPrelude(textured):prelude)+vert.code+frag.code});
      ready=gpu.createRenderPipelineAsync({layout:'auto',vertex:{module,entryPoint:'vs',buffers},
        fragment:{module,entryPoint:'fs',targets:[color]}});
    }finally{error=gpu.popErrorScope();}
    const [handle,failure]=await Promise.all([ready,error]);
    check(!failure,'pipeline validation');
    cmd.objects.set(id,{kind:'pipeline',size:0,pipeline:handle,bindings,buffers,format,fixed,textured});
    cmd.log('Translated guest vertex and fragment pair '+vs+' + '+fs+(textured?' (textured)':''));
  }catch(e){set(result,68,1);cmd.log('Pipeline rejected: '+label+' ('+e.message.slice(0,110)+')');}
  return reply;
}

export function texture(cmd,id,v,op){
  const base=op===521?64:56;
  const fmt=u32(v,base),[format,bpp]=formats.get(fmt)??[],width=u32(v,base+8),height=u32(v,base+12);
  check(format&&width&&height&&width<=4096&&height<=4096,'texture size or format '+fmt);
  const type=u32(v,base+4),depth=u32(v,base+16),mips=u32(v,base+20);
  const layers=u32(v,base+24),samples=u32(v,base+28);
  check((type===2||(type===0&&height===1&&mips===1))&&depth===1&&layers===1&&samples===1&&mips>0&&
    mips<=1+Math.floor(Math.log2(Math.max(width,height))),
    'texture type '+type+' depth '+depth+' mips '+mips+' layers '+layers+' samples '+samples);
  let size=0;
  for(let mip=0;mip<mips;mip++)size+=Math.max(1,width>>mip)*Math.max(1,height>>mip)*bpp;
  check(cmd.allocated+size<=64<<20,'texture memory limit');
  let linear;
  if(op===519)check(!u64(v,40),'heap texture');
  else{
    const buffer=u64(v,32),offset=u64(v,40),pitch=u64(v,48),b=cmd.objects.get(buffer);
    check(mips===1&&b?.kind==='buffer'&&offset%Math.max(4,bpp)===0&&pitch%bpp===0&&pitch>=width*bpp&&
      offset+(height-1)*pitch+width*bpp<=b.size,'linear texture extent');
    linear={id:buffer,offset,pitch};
    if(op===521)cmd.log('IOSurface '+u32(v,56)+' plane '+u32(v,60)+' '+width+'x'+height);
  }
  const usage=GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING;
  const handle=cmd.gpu.createTexture({size:[width,height],mipLevelCount:mips,format,usage});
  cmd.objects.set(id,{kind:'texture',size,handle,width,height,format,bpp,linear,mips,glass:type===2&&glassFormats.has(fmt)});
  cmd.allocated+=size;
}

// MTLSamplerDescriptor values from the guest. The RGFX sampler-state
// completion carries the guest-owned identity, never a native GPU pointer.
export function sampler(cmd,id,v,seq){
  check((v.byteLength===72||(v.byteLength===80&&!u32(v,72)&&!u32(v,76)))&&
    (u32(v,68)&3)===1&&!u32(v,52)&&u32(v,56)===1,'unsupported sampler');
  const filter=['nearest','linear'],address=['clamp-to-edge',null,'repeat','mirror-repeat'];
  const minFilter=filter[u32(v,24)],magFilter=filter[u32(v,28)],mips=u32(v,32);
  const addressModeU=address[u32(v,36)],addressModeV=address[u32(v,40)];
  check(minFilter&&magFilter&&mips<=2&&addressModeU&&addressModeV,'sampler modes');
  const lodMinClamp=mips?v.getFloat32(60,true):0,lodMaxClamp=mips?v.getFloat32(64,true):0;
  check(Number.isFinite(lodMaxClamp)&&lodMinClamp>=0&&lodMinClamp<=lodMaxClamp,'sampler LOD');
  const state=cmd.gpu.createSampler({addressModeU,addressModeV,minFilter,magFilter,
    mipmapFilter:mips===2?'linear':'nearest',lodMinClamp,lodMaxClamp});
  cmd.objects.set(id,{kind:'sampler',state,size:0});
  const reply=event(1028,seq,32);
  view(reply).setBigUint64(24,BigInt(id),true);
  return reply;
}
