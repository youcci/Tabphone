import {xrLayout} from './metal-xr.mjs';
import {buildGenericRenderPipeline} from './metal-generic-render.mjs';
import {addressFlags,fragmentSampling} from './metal-sampling.mjs';
import {materialProfile,materialPrelude} from './metal-material.mjs';
import {brimProfile,brimPrelude} from './metal-brim.mjs';
import {blurProfile,blurPrelude} from './metal-blur.mjs';
import {mapProfile,mapPrelude,vectorLayout} from './metal-maps.mjs';
import {astcEdge,compatibleViews,dynamicPipelineLayout,newTextureView} from './metal-view.mjs';
import {siriProfile,siriPrelude} from './metal-siri.mjs';
// The virtual device binds the application's own resources. It has no
// dependency on the display or the software renderer's shape scanner.
import {view,u32,u64,check} from './metal-wire.mjs';

// Keep the fragment order in sync with metal-bridge/src/lib.rs.
// The half-precision programs read a different uniform layout.
const glassModes=['r','minimal','cr','c','e','re','ce','all'];
function glassStages(vs,fs){
  if(vs==='sdf_filter_vert_lph'||vs==='sdf_filter_vert_lpf'){
    const half=vs.endsWith('_lph'),suffix=half?'_lph':'_lpf',vertex=half?118:128;
    const foreground=fs==='glass_foreground_sdf'+suffix;
    const mode=foreground?8:glassModes.findIndex(m=>fs==='glass_background_sdf_'+m+suffix);
    if(mode>=0)return {vertex,fragment:vertex+1+mode,half,foreground,analytic:true};
    return;
  }
  const half=vs==='variable_blur_vert_lph';
  if(!half&&vs!=='variable_blur_vert_lpf')return;
  if(fs===(half?'glass_foreground_lph':'glass_foreground_lpf'))
    return {vertex:half?96:4,fragment:half?110:109,half,foreground:true};
  const mode=glassModes.findIndex(m=>fs==='glass_background_'+m+(half?'_lph':'_lpf'));
  if(mode<0)return;
  return {vertex:half?96:4,fragment:half?97+mode:mode<4?5+mode:101+mode,half};
}
export function glassPrelude(analytic){return `
struct AirVertex {
  @builtin(position) position:vec4f,
  @location(0) uv:vec2f,
  @location(1) sdf:vec2f
}
@group(0) @binding(0) var<uniform> metalData:array<vec4u,${analytic?32:29}>;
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
  let footprint=${analytic?'0.0':'fwidth(airSdf(v.sdf,0u).x)'};
  return airGlass(v.position,v.uv,v.sdf,0u,footprint);
}
`;}
// Metal's [[color(0)]] input must observe earlier fragments in this
// attachment. A pass split in Render.end supplies its read-only view.
const lumaPrelude=`
struct AirVertex {
  @builtin(position) position:vec4f,
  @location(0) color:vec4f,
  @location(1) uv:vec2f
}
@group(0) @binding(0) var<uniform> metalData:array<vec4u,29>;
@group(0) @binding(1) var lumaTable:texture_2d<f32>;
@group(0) @binding(2) var linearFilter:sampler;
@group(0) @binding(3) var prior:texture_2d<f32>;
@vertex fn vs(@location(0) p:vec4f,@location(1) uv:vec2f,@location(3) c:vec4f)->AirVertex {
  return airVertex(p,uv,quantizeToF16(c));
}
@fragment fn fs(v:AirVertex)->@location(0) vec4f {
  let background=textureLoad(prior,vec2i(v.position.xy),0);
  return airLuma(v.position,v.color,v.uv,quantizeToF16(background));
}
`;
const colorPrelude=(textured,fetchColor,readMask,compact,colorBytes,interpolation)=>`
struct AirVertex {
  @builtin(position) position:vec4f,
  @location(0) @interpolate(${interpolation}, center) color:vec4f,
  @location(1) @interpolate(${interpolation}, center) uv:vec2f,
  @location(2) @interpolate(${interpolation}, center) uv1:vec2f
}
@group(0) @binding(0) var<uniform> metalData:array<vec4u,${29+Math.ceil(colorBytes/16)}>;
@group(0) @binding(9) var<storage,read> gammaTables:array<u32,32768>;
@group(0) @binding(1) var sourceTexture:texture_2d<f32>;
@group(0) @binding(2) var imageSampler:sampler;
@group(0) @binding(3) var prior:texture_2d<f32>;
@group(0) @binding(4) var noiseTexture:texture_2d<f32>;
@group(0) @binding(5) var noiseSampler:sampler;
@group(0) @binding(6) var auxTexture:texture_2d<f32>;
@group(0) @binding(7) var auxSampler:sampler;
@group(0) @binding(8) var maskTexture:texture_2d<f32>;
@vertex fn vs(@location(0) p:vec4f,${compact?'':'@location(1) uv:vec2f,@location(2) st:vec2f,'}@location(3) c:vec4f)->AirVertex {
  return airVertex(p,${compact?'vec2f(0),vec2f(0)':'uv,st'},quantizeToF16(c));
}
@fragment fn fs(v:AirVertex)->@location(0) vec4f {
  let background=${fetchColor?'quantizeToF16(textureLoad(prior,vec2i(v.position.xy),0))':'vec4f(0)'};
  let mask=${readMask?'quantizeToF16(textureLoad(maskTexture,vec2i(v.position.xy),0))':'vec4f(0)'};
  return ${textured?'airTextured(quantizeToF16(v.color),v.uv,v.uv1,v.position,background,mask)':'airColor(quantizeToF16(v.color),v.position,background,mask)'};
}
`;
// MTLPixelFormat raw values and byte widths. Only the four-channel
// normalized / float targets below are supported by the glass shader ABI.
const formats=new Map([
  [1,['r8unorm',1]],[10,['r8unorm',1]],[12,['r8snorm',1]],[13,['r8uint',1]],[14,['r8sint',1]],
  [20,['r16unorm',2]],[22,['r16snorm',2]],[23,['r16uint',2]],[24,['r16sint',2]],[25,['r16float',2]],
  [30,['rg8unorm',2]],[32,['rg8snorm',2]],[33,['rg8uint',2]],[34,['rg8sint',2]],
  // BGR5A1 has no WebGPU equivalent. Preserve the packed bits for
  // transfers only. Reject binding as a sampled or renderable texture.
  [43,['r16uint',2]],
  [53,['r32uint',4]],[54,['r32sint',4]],[55,['r32float',4]],
  [60,['rg16unorm',4]],[62,['rg16snorm',4]],[63,['rg16uint',4]],[64,['rg16sint',4]],[65,['rg16float',4]],
  [70,['rgba8unorm',4]],[71,['rgba8unorm-srgb',4]],[72,['rgba8snorm',4]],[73,['rgba8uint',4]],[74,['rgba8sint',4]],
  [80,['bgra8unorm',4]],[81,['bgra8unorm-srgb',4]],[90,['rgb10a2unorm',4]],
  [92,['rg11b10ufloat',4]],[93,['rgb9e5ufloat',4]],
  [103,['rg32uint',8]],[104,['rg32sint',8]],[105,['rg32float',8]],
  [110,['rgba16unorm',8]],[112,['rgba16snorm',8]],[113,['rgba16uint',8]],[114,['rgba16sint',8]],
  // Both ASTC footprints use 16 bytes per block, even at cropped edges.
  [186,['astc-4x4-unorm-srgb',16]],[204,['astc-4x4-unorm',16]],
  [194,['astc-8x8-unorm-srgb',16]],[212,['astc-8x8-unorm',16]],
  [550,['rgba16float',8]],[552,['rgba16float',8]],[553,['rgba16float',8]],[554,['rgba16float',8]],[115,['rgba16float',8]],
  // Apple bi-planar RGB8/RGB10 2P IOSurfaces (540..545, e.g. RenderBox 542 '_RB4')
  // back onto rgba16float via ycbcr.mjs read/write conversion passes.
  [540,['rgba16float',8]],[541,['rgba16float',8]],[542,['rgba16float',8]],
  [543,['rgba16float',8]],[544,['rgba16float',8]],[545,['rgba16float',8]],
  [123,['rgba32uint',16]],[124,['rgba32sint',16]],[125,['rgba32float',16]],
  [250,['depth16unorm',2]],[252,['depth32float',4]],[253,['stencil8',1]],
  [255,['depth24plus-stencil8',4]],[260,['depth32float-stencil8',8]]
]);
export const storageFormats=new Set([
  'rgba8unorm','rgba8snorm','rgba8uint','rgba8sint',
  'rgba16float','rgba16uint','rgba16sint',
  'rgba32float','rgba32uint','rgba32sint',
  'r32float','r32uint','r32sint','rg32float','rg32uint','rg32sint'
]);
const glassFormats=new Set([70,71,80,81,90,110,115,542,550,552,553,554]);
function checkColorSupport(cmd,fmt){
  // Metal 16-bit normalized formats require WebGPU texture-formats-tier1.
  if(fmt===20||fmt===22||fmt===60||fmt===62||fmt===110||fmt===112)
    check(cmd.gpu.features.has('texture-formats-tier1'),'16-bit normalized texture requires texture-formats-tier1');
}
const vertexFormats=new Map([[9,'unorm8x4'],[12,'snorm8x4'],[13,'uint16x2'],[19,'unorm16x2'],[21,'unorm16x4'],
  [22,'snorm16x2'],[24,'snorm16x4'],[25,'float16x2'],[27,'float16x4'],[28,'float32'],
  [29,'float32x2'],[30,'float32x3'],[31,'float32x4']]);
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
  check(total>0&&total<=32<<20&&n>0&&start+n<=total,'library span '+start+'+'+n+'/'+total);
  let lib=cmd.objects.get(id);
  if(!start){
    check(!lib&&cmd.allocated+total<=cmd.capacity,'library allocation');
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
// Keep successful immutable translations local to this compiler/device.
// Limit both the number of GPU objects and the size of retained strings.
class Recent {
  entries=new Map();
  units=0;
  hits=0;
  requests=0;
  get(key){
    this.requests++;
    const value=this.entries.get(key);
    if(value){
      this.hits++;
      this.entries.delete(key);
      this.entries.set(key,value);
      return value.result;
    }
  }
  put(key,result,units=key.length){
    if(units>524288||this.entries.has(key))return;
    this.entries.set(key,{result,units});
    this.units+=units;
    while(this.entries.size>192||this.units>4*1024*1024){
      const oldest=this.entries.keys().next().value;
      this.drop(oldest);
    }
  }
  drop(key){
    this.units-=this.entries.get(key)?.units??0;
    this.entries.delete(key);
  }
}
const stages=new WeakMap(),libraries=new WeakMap(),pipelines=new WeakMap(),diskCaches=new WeakMap(),pipelineCaches=new WeakMap(),samplers=new WeakMap();
export function setShaderCache(api,cache){
  if(api&&cache)diskCaches.set(api,cache);
}
export function setPipelineCache(gpu,cache){
  if(gpu&&cache)pipelineCaches.set(gpu,cache);
}
export function translationStats(device){
  const counts=cache=>(cache?.hits??0)+'/'+(cache?.requests??0);
  return 'reused stages '+counts(stages.get(device.compiler))+
    ', render pipelines '+counts(pipelines.get(device.gpu));
}
let nextLibrary=0;
function recent(table,owner){
  let cache=table.get(owner);
  if(!cache)table.set(owner,cache=new Recent());
  return cache;
}
export function compile(api,lib,profile,constants=new Uint8Array()){
  const specialized=constants.length>0;
  check(lib?.kind==='library'&&lib.next===lib.size,'incomplete library');
  // A library is immutable after its final upload. An ID can be reused
  // by a different client or a later library, so key by object identity.
  if(!libraries.has(lib))libraries.set(lib,++nextLibrary);
  const cache=recent(stages,api);
  const key=constants.length<=8192?
    libraries.get(lib)+'/'+profile+'/'+String.fromCharCode(...constants):null;
  const hit=key&&cache.get(key);
  if(hit)return hit;
  const disk=diskCaches.get(api);
  let diskKey=null;
  if(disk&&constants.length<=8192){
    lib._contentHash??=disk.hashBytes(lib.bytes);
    diskKey=lib._contentHash+':'+profile+':'+(specialized?disk.hashBytes(constants):'0');
    const saved=disk.get(diskKey);
    if(saved){
      if(key)cache.put(key,saved,key.length+saved.code.length);
      return saved;
    }
  }
  const ptr=api.reserve(lib.size+constants.length);
  check(ptr,'library memory');
  new Uint8Array(api.memory.buffer,ptr,lib.size).set(lib.bytes);
  if(specialized)new Uint8Array(api.memory.buffer,ptr+lib.size,constants.length).set(constants);
  const n=api.compile_with_constants(profile,constants.length);
  if(n<0&&n>=-80)throw Error('AIR '+profile+' '+new TextDecoder().decode(new Uint8Array(api.memory.buffer,api.result(),-n)));
  check(n>0&&n<=262144,'unsupported AIR program '+profile);
  const code=new TextDecoder().decode(new Uint8Array(api.memory.buffer,api.result(),n));
  const stage={code,textured:!!api.textured_stage(),resources:(profile===9||profile===10)?api.fixed_bindings():0};
  if(profile>=160&&profile<200)stage.mapSlots=Array.from({length:9},(_,i)=>api.vector_binding(i));
  if(key)cache.put(key,stage,key.length+code.length);
  if(diskKey)disk.put(diskKey,stage);
  return stage;
}

export function compileGeneric(api,lib,name,constants=new Uint8Array()){
  const specialized=constants.length>0;
  check(lib?.kind==='library'&&lib.next===lib.size,'incomplete library');
  check(typeof api.compile_generic_compute==='function','unsupported kernel');
  const entry=new TextEncoder().encode(name);
  check(entry.length>0&&entry.length<=256,'unsupported kernel');
  if(!libraries.has(lib))libraries.set(lib,++nextLibrary);
  const cache=recent(stages,api);
  const key=constants.length<=8192?
    libraries.get(lib)+'/gc/'+name+'/'+String.fromCharCode(...constants):null;
  const hit=key&&cache.get(key);
  if(hit)return hit;
  const disk=diskCaches.get(api);
  let diskKey=null;
  if(disk&&constants.length<=8192){
    lib._contentHash??=disk.hashBytes(lib.bytes);
    diskKey=lib._contentHash+':gc:'+name+':'+(specialized?disk.hashBytes(constants):'0');
    const saved=disk.get(diskKey);
    if(saved){
      if(key)cache.put(key,saved,key.length+saved.code.length);
      return saved;
    }
  }
  const ptr=api.reserve(lib.size+entry.length+constants.length);
  check(ptr,'kernel memory');
  const mem=new Uint8Array(api.memory.buffer,ptr,lib.size+entry.length+constants.length);
  mem.set(lib.bytes,0);
  mem.set(entry,lib.size);
  if(specialized)mem.set(constants,lib.size+entry.length);
  const n=api.compile_generic_compute(entry.length,constants.length);
  if(n<0&&n>=-80)throw Error('generic compute '+new TextDecoder().decode(new Uint8Array(api.memory.buffer,api.result(),-n)));
  check(n>0&&n<=262144,'unsupported kernel');
  const code=new TextDecoder().decode(new Uint8Array(api.memory.buffer,api.result(),n));
  const stage={code,textured:false,resources:0};
  if(key)cache.put(key,stage,key.length+code.length);
  if(diskKey)disk.put(diskKey,stage);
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
    'dst','one-minus-dst','dst-alpha','one-minus-dst-alpha','src-alpha-saturated',
    'constant','one-minus-constant','constant','one-minus-constant'];
  const component=at=>{
    const operation=['add','subtract','reverse-subtract','min','max'][u32(v,at+8)];
    check(operation,'blend operation');
    if(operation==='min'||operation==='max')return {operation,srcFactor:'one',dstFactor:'one'};
    if(at===136)check(u32(v,at)<13&&u32(v,at+4)<13,'unsupported blend factors for RGB');
    const srcFactor=factors[u32(v,at)],dstFactor=factors[u32(v,at+4)];
    check(srcFactor&&dstFactor,'blend factors');
    return {operation,srcFactor,dstFactor};
  };
  return {format,writeMask,blend:{color:component(136),alpha:component(148)}};
}

// A deferred pipeline is still compiling, or done but not picked up yet. Its
// first draw waits here, and fails here if the browser rejected it after all.
export async function finishPipeline(pipe,profile){
  const {deferred}=pipe;
  if(deferred.pending){
    const start=performance.now();
    if(profile)profile.asyncPipeDrawWaits=(profile.asyncPipeDrawWaits||0)+1;
    try{await deferred.pending;}
    finally{
      if(profile)profile.asyncPipeDrawWaitMs=(profile.asyncPipeDrawWaitMs||0)+performance.now()-start;
    }
  }
  pipe.pipeline=deferred.handle;
  pipe.deferred=null;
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
    if(!u32(v,52)&&str(40)!=='path_edges_vertex'){
      const vsOnly=str(40);
      label=vsOnly.replace(/[^a-zA-Z0-9.:_ +]/g,'?').slice(0,84);
      if(await buildGenericRenderPipeline(cmd,id,bytes,v,vsOnly,'',{
        formats,checkColorSupport,colorTarget,
        stageCache:recent(stages,cmd.compiler),diskCache:diskCaches.get(cmd.compiler),
        pipeRecent:recent(pipelines,cmd.gpu),pipeDisk:pipelineCaches.get(cmd.gpu),
      }))return reply;
      throw Error('unsupported function');
    }
    const vs=str(40),fs=str(48),glass=glassStages(vs,fs);
    label=(vs+' + '+fs).replace(/[^a-zA-Z0-9.:_ +]/g,'?').slice(0,84);
    const path=vs==='path_blit_vert_lph'&&fs==='attachment_clear_frag_lph';
    const material=materialProfile(vs,fs);
    const brim=brimProfile(vs,fs),blur=blurProfile(vs,fs),standard=vs==='std_vert1_lph';
    const maps=mapProfile(vs,fs);
    const siri=siriProfile(vs,fs);
    const fixed=vs==='fixed_vert_lph_spc'&&fs==='fixed_frag_lph_cph';
    const luma=vs==='std_vert1_lph'&&fs==='luma_boost_lph';
    if(!path&&!material&&!brim&&!blur&&!maps&&!siri&&!luma&&!fixed&&!glass){
      if(typeof cmd.compiler?.compile_generic_render==='function'&&fs.length>0){
        if(await buildGenericRenderPipeline(cmd,id,bytes,v,vs,fs,{
          formats,checkColorSupport,colorTarget,
          stageCache:recent(stages,cmd.compiler),diskCache:diskCaches.get(cmd.compiler),
          pipeRecent:recent(pipelines,cmd.gpu),pipeDisk:pipelineCaches.get(cmd.gpu),
        }))return reply;
      }
      cmd.log('Requested '+u32(v,68)+' vertex constants, '+u32(v,76)+' fragment constants, '+
        u32(v,92)+' attributes, '+u32(v,100)+' color slots');
      throw Error('unsupported function');
    }
    const slot=(path||fixed)&&u32(v,100)>1&&u32(v,200)?1:0;
    const target=u32(v,128+slot*40);
    checkColorSupport(cmd,target);
    const integer=brim===111||brim===112;
    const valid=integer?(target===63||target===103)&&!u32(v,132):glassFormats.has(target)||siri===68&&target===10;
    const format=valid&&formats.get(target)[0];
    const slots=u32(v,100);
    const samples=u32(v,96),depth=u32(v,104),stencil=u32(v,108),flags=u32(v,112);
    const depthFormat=depth||stencil?formats.get(depth||stencil)?.[0]:null;
    check((!depth||depthFormat?.startsWith('depth'))&&(!stencil||depthFormat?.endsWith('stencil8'))&&
      (!depth||!stencil||depth===stencil),'pipeline depth-stencil format');
    check((siri!==70||samples===4)&&format&&(samples===1||samples===4)&&(!(luma||brim)||samples===1)&&slots>=1&&slots<=8
      &&(flags===4||flags===5&&samples===4),'pipeline state '+[96,100,104,108,112,128].map(p=>u32(v,p)).join('/'));
    // Unused descriptors can carry the other two framebuffer formats.
    // The specialized program must only export the selected attachment.
    for(let i=0;i<slots;i++)check(i===slot||!u32(v,160+40*i),'multiple color writes');
    const params=p=>{
      const at=u32(v,p),n=u32(v,p+4);
      if(!n)return new Uint8Array();
      check((fixed||siri===72||maps>=160||maps===76&&p===64)&&n<=128&&at>=496&&at+40*n<=bytes.length,'function constants');
      return bytes.subarray(at,at+40*n);
    };
    const bindings=[],buffers=[];
    const layoutOffset=u32(v,80),attributeOffset=u32(v,88);
    // QuartzCore shares a four-attribute interleaved layout with the
    // fixed shaders. A three-input stage ignores the trailing color.
    const extraColor=path||vs.startsWith('variable_blur_vert_')||vs.startsWith('sdf_filter_vert_');
    const compact=fixed&&u32(v,92)===2;
    const count=maps>=160?Math.min(u32(v,92),8):compact?2:extraColor&&u32(v,92)===4?4:siri?0:maps?(maps===78?2:1):fixed||standard||blur||material===115||material===116?4:3;
    check((siri||u32(v,84)>0)&&u32(v,84)<=count&&u32(v,92)===count,'vertex layout');
    for(let i=0;i<u32(v,84);i++){
      const p=layoutOffset+i*16,slot=u32(v,p),arrayStride=u32(v,p+4);
      check(slot<31&&arrayStride>0&&arrayStride<=2048&&u32(v,p+8)===1&&u32(v,p+12)===1,'vertex stride');
      bindings.push(slot);buffers.push({arrayStride,attributes:[]});
    }
    for(let i=0;i<count;i++){
      const p=attributeOffset+i*16,shaderLocation=u32(v,p),format=vertexFormats.get(u32(v,p+4));
      const b=buffers[bindings.indexOf(u32(v,p+12))];
      check(b&&(compact?shaderLocation===0||shaderLocation===3:shaderLocation<count)&&format,'vertex format '+u32(v,p+4));
      b.attributes.push({shaderLocation,format,offset:u32(v,p+8)});
    }
    if(path){
      bindings.splice(0,bindings.length,1);
      buffers.splice(0,buffers.length,{arrayStride:24,stepMode:'instance',attributes:[
        {shaderLocation:0,format:'float32x4',offset:0},{shaderLocation:1,format:'float16x4',offset:16}]});
    }
    const color=colorTarget(new DataView(v.buffer,v.byteOffset+40*slot,v.byteLength-40*slot),format);
    if(maps===172&&!color.blend)color.blend={
      color:{srcFactor:'src-alpha',dstFactor:'one-minus-src-alpha'},
      alpha:{operation:'max',srcFactor:'one',dstFactor:'one'}};
    const api=cmd.compiler;
    const vertexParams=params(64);
    // Grid's function constant 1 enables the additional tile buffer.
    if(maps===76)check(vertexParams.length===40&&u32(view(vertexParams),0)===1&&
      u32(view(vertexParams),4)===53&&vertexParams[8]<=1,'grid specialization');
    const spline=maps===76&&!!vertexParams[8];
    let vertexProfile=glass?.vertex,fragmentProfile=glass?.fragment;
    if(path){vertexProfile=141;fragmentProfile=142;}else if(maps||siri){
      vertexProfile=maps||siri;
      fragmentProfile=vertexProfile+1;
    }else if(material){
      vertexProfile=standard?11:material===117||material===148?96:80;
      fragmentProfile=material;
    }else if(brim){
      vertexProfile=brim===111?11:96;
      fragmentProfile=brim;
    }else if(blur){
      vertexProfile=standard?11:blur===93?92:80;
      fragmentProfile=blur;
    }else if(fixed||luma){
      vertexProfile=fixed?9:11;
      fragmentProfile=vertexProfile+1;
    }
    const vert=compile(api,cmd.objects.get(u64(v,24)),vertexProfile,vertexParams);
    const frag=compile(api,cmd.objects.get(u64(v,32)),fragmentProfile,params(72));
    if(fixed)check(compact===!!(vert.resources&0x10000000),'fixed vertex layout');
    if(fixed)check((frag.resources>>7&1)===slot,'fixed attachment');
    const perspective=!!(frag.resources&0x40000000);
    if(fixed)check(perspective===!!(vert.resources&0x40000000),'mixed interpolation');
    const textured=frag.textured;
    check(!textured||vert.textured,'mismatched stage varyings');
    // fixed_bindings encodes buffer 1 in bytes (bits 8..16) and buffer
    // 4 in half4 vectors (bits 17..23). Only snapshot live AIR loads.
    const fixedBytes=(frag.resources>>>8)&511,colorBytes=((frag.resources>>>17)&127)*8;
    const gamma=!!(frag.resources&0x20000000);
    const readMask=!!(frag.resources&0x1000000),uvMatrix=vert.textured,sampled=!!(frag.resources&2),lodBias=!!(frag.resources&4);
    const fetchColor=luma||!!(frag.resources&8),noiseScale=!!(frag.resources&16),noise=!!(frag.resources&32),auxFlag=!!(frag.resources&64);
    check(!fetchColor||samples===1,'multisample framebuffer input');
    const gpu=cmd.gpu;
    const dynSpec=fixed?('fixed:'+((sampled?1:0)|(fetchColor?2:0)|(noise?4:0)|(auxFlag?8:0)|(readMask?16:0)|(gamma?32:0))):
      path?'path':
      luma?'luma':
      blur?'blur':
      brim?(brim===111?'brim:111':'brim:2'):
      material?(material===115||material===116?'mat:115':material===117?'mat:117':'mat:114'):
      glass?('glass:'+(glass.analytic?1:0)):null;
    const dynLayout=dynSpec?dynamicPipelineLayout(gpu,dynSpec):null;
    const vector=maps>=160?vectorLayout(vert.mapSlots,frag.mapSlots):null;
    check(!vector?.prior||samples===4,'map sample count');
    const prelude=vector?vector.prelude:path?'':material?materialPrelude(standard,material):
      brim?brimPrelude(brim):blur?blurPrelude(standard,blur):
      maps?mapPrelude(maps):siri?siriPrelude(siri):luma?lumaPrelude:
      fixed?colorPrelude(textured,fetchColor,readMask,compact,colorBytes,perspective?'perspective':'linear'):
      glassPrelude(glass.analytic);
    const code=((fixed||blur||maps===78)?fragmentSampling:'')+prelude+vert.code+frag.code;
    const cache=recent(pipelines,gpu);
    // Include all dynamic descriptor fields, even when shader text is
    // identical. Bind groups, resources and dynamic raster state stay local.
    const key=JSON.stringify([buffers,color,samples,flags,depthFormat])+code;
    let baked=cache.get(key);
    const pipeCache=pipelineCaches.get(gpu),device=cmd.memory?.device,profile=device?.profile;
    // LAB_ASYNC_PIPELINE: this adapter and browser accepted the same pipeline
    // before, so answer the guest now and let the first draw wait for the rest.
    const known=!baked&&device?.asyncPipelines&&pipeCache?.validated?.(key);
    if(!baked&&pipeCache){
      baked=known?pipeCache.peek(key):await pipeCache.get(key);
      if(baked){
        cache.put(key,baked);
        pipeCache.markValidated?.(key);
      }
    }
    if(!baked){
      if(!known&&device?.asyncPipelines&&profile)profile.asyncPipeSyncMisses=(profile.asyncPipeSyncMisses||0)+1;
      gpu.pushErrorScope('validation');
      let ready,error,descriptor;
      try{
        const module=gpu.createShaderModule({
          label:maps?'Guest VectorKit':siri?'Guest SiriUICore':'Guest QuartzCore',code});
        descriptor={layout:dynLayout?dynLayout.pipelineLayout:'auto',vertex:{module,entryPoint:'vs',buffers},
          fragment:{module,entryPoint:'fs',targets:[color]},primitive:{frontFace:'cw'},
          multisample:{count:samples,alphaToCoverageEnabled:!!(flags&1)}};
        if(depthFormat)descriptor.depthStencil={format:depthFormat,depthWriteEnabled:false,depthCompare:'always'};
        ready=gpu.createRenderPipelineAsync(descriptor);
      }finally{error=gpu.popErrorScope();}
      const compiled={handle:null,descriptor,sharedVariants:new Map()};
      compiled.pending=Promise.all([ready,error]).catch(async cause=>{
        const info=await descriptor.vertex.module.getCompilationInfo();
        const first=info.messages.find(m=>m.type==='error');
        if(first)throw Error('WGSL '+first.lineNum+' '+first.message);
        throw cause;
      }).then(([handle,failure])=>{
        check(!failure,'pipeline validation');
        compiled.handle=handle;
        compiled.pending=null;
        pipeCache?.put(key,{label:descriptor.vertex.module.label,buffers,targets:descriptor.fragment.targets,samples,flags,depthFormat,code,dynSpec});
        pipeCache?.markValidated?.(key);
      });
      if(!known)await compiled.pending;
      baked=compiled;
      cache.put(key,baked);
    }
    const {handle,descriptor}=baked;
    if(!handle){
      if(profile)profile.asyncPipeDeferHits=(profile.asyncPipeDeferHits||0)+1;
      baked.pending.catch(e=>{
        cache.drop(key);pipeCache.forget(key);
        cmd.log('Pipeline rejected: '+label+' ('+e.message.slice(0,110)+')');
      });
    }
    const sharedVariants=baked.sharedVariants??=new Map();
    // Prewarm QuartzCore triangle-strip (primitive=4) asynchronously so first draw never stalls.
    if(!depthFormat&&(fixed||blur||brim||material||glass||luma)&&!sharedVariants.has(4)&&!baked._stripPrewarmed&&typeof gpu.createRenderPipelineAsync==='function'){
      baked._stripPrewarmed=true;
      const stripDesc={...descriptor,primitive:{frontFace:'cw',cullMode:'none',topology:'triangle-strip'}};
      gpu.createRenderPipelineAsync(stripDesc).then(p=>{
        if(!sharedVariants.has(4))sharedVariants.set(4,p);
      },()=>{});
    }
    const hasDiscard=/\bdiscard\b/.test(code);
    const writesMemory=/\bvar\s*<\s*storage\s*,\s*read_write\b|\btextureStore\b/.test(code);
    const opaqueCover=!!(
      !slot&&!readMask&&!fetchColor&&!luma&&!siri&&!vector&&!path&&!brim&&
      !depthFormat&&samples===1&&!(flags&1)&&
      !color.blend&&color.writeMask===0xf&&
      !hasDiscard&&!writesMemory
    );
    const linearPos=!!(fixed||standard||vs==='downsample_blur_vert_lph');
    cmd.objects.set(id,{kind:'pipeline',size:0,pipeline:handle,bindings,buffers,format,path,slot,
      glassProgram:glass?fs:null,analytic:glass?.analytic,halfGlass:glass?.half,foreground:glass?.foreground,
      fixed,fixedBytes,colorBytes,gamma,readMask,uvMatrix,dualUV:!!(vert.resources&0x2000000),
      sampled,lodBias,fetchColor,noiseScale,noise,aux:auxFlag,
      secondSampler:!!(frag.resources&0x4000000),secondBias:!!(frag.resources&0x8000000),
      opaqueCover,writesMemory,linearPos,
      luma,siri,maps,vector,spline,blur,brim,material,descriptor,depthFormat,samples,variants:new Map(),sharedVariants,dynLayout,deferred:handle?null:baked});
    cmd.log('Translated guest vertex and fragment pair '+vs+' + '+fs+(sampled?' (textured)':''));
  }catch(e){set(result,68,1);cmd.log('Pipeline rejected: '+label+' ('+e.message.slice(0,110)+')');}
  return reply;
}

function textureLayout(cmd,v,base,op){
  check(v.byteLength>=base+48,'short texture descriptor');
  const fmt=u32(v,base),[format,bpp]=formats.get(fmt)??[],width=u32(v,base+8),height=u32(v,base+12);
  check(format&&(fmt<540||fmt>545)&&width&&height&&width<=4096&&height<=4096,'texture size or format '+fmt);
  checkColorSupport(cmd,fmt);
  const type=u32(v,base+4),depth=u32(v,base+16),mips=u32(v,base+20);
  const layers=u32(v,base+24),samples=u32(v,base+28);
  const volume=type===7,multi=type===4,aspect=fmt>=250&&fmt<=260;
  const xr64=fmt===552||fmt===553,xr=fmt===550||fmt===554||xr64,astc=astcEdge(fmt);
  const softwareAstc=astc&&(!cmd.gpu.features.has('texture-compression-astc')||
    !!(width%astc||height%astc)&&!cmd.gpu.features.has('texture-compression-unaligned'));
  if(astc){
    check(op===519&&type===2&&samples===1&&layers===1,'ASTC texture type');
    check(!softwareAstc||cmd.memory?.device?.astcDecoder,'ASTC unavailable');
  }
  if(xr&&(!xr64||op!==519))check((op===521||op===519||xr64&&op===539)&&type===2&&layers===1&&mips===1&&samples===1,'XR10 texture type');
  const dimension=volume?'3d':'2d';
  const cube=type===5||type===6,array=type===3||type===6;
  const slices=cube?layers*6:layers;
  check((!cube||width===height)&&layers>0&&(array||layers===1)&&
    (slices===1||op===519&&!aspect&&slices<=cmd.gpu.limits.maxTextureArrayLayers),'texture slices');
  const limit=volume?cmd.gpu.limits.maxTextureDimension3D:4096;
  check((type===2||type===0&&height===1&&mips===1||volume||multi||cube||array)&&
    samples===(multi?4:1)&&depth>0&&(volume||depth===1)&&Math.max(width,height,depth)<=limit&&
    mips>0&&mips<=1+Math.floor(Math.log2(Math.max(width,height,depth)))&&
    (!multi||mips===1)&&(!(multi||volume||aspect)||op===519)&&!(volume&&aspect),
    'texture type '+type+' depth '+depth+' mips '+mips+' layers '+layers+' samples '+samples);
  check(fmt!==260||cmd.gpu.features.has('depth32float-stencil8'),'depth-stencil format');
  check(!multi||glassFormats.has(fmt)||aspect||[10,25,30,65].includes(fmt),'multisampled format '+fmt);
  let size=0;
  const extent=n=>astc?Math.ceil(Math.max(1,n)/astc):Math.max(1,n);
  for(let mip=0;mip<mips;mip++)size+=extent(width>>mip)*extent(height>>mip)*
    Math.max(1,depth>>mip)*bpp*samples*slices;
  // Keep the Metal heap footprint in compressed blocks. Charge the client
  // separately for the expanded WebGPU allocation, including mip tails.
  let physical=size;
  if(softwareAstc){
    let rgba=0;
    for(let i=0;i<mips;i++)rgba+=4*Math.max(1,width>>i)*Math.max(1,height>>i);
    physical=Math.max(physical,rgba);
  }
  return {fmt,format:softwareAstc?(format.endsWith('-srgb')?'rgba8unorm-srgb':'rgba8unorm'):format,
    bpp,width,height,type,depth,mips,samples,volume,multi,aspect,dimension,size,slices,xr,xr64,astc,softwareAstc,physical};
}

// Device-local texture placements are logical ranges. The guest allocator
// and texture creation must agree on every mip, depth slice and sample.
export function heapTextureSize(cmd,v,seq){
  check(v.byteLength===72,'heap query length');
  const {size}=textureLayout(cmd,v,24,519);
  const bytes=event(1027,seq,40),out=view(bytes);
  const align=256;
  out.setBigUint64(24,BigInt(Math.ceil(size/align)*align),true);
  out.setBigUint64(32,BigInt(align),true);
  return bytes;
}

export function texture(cmd,id,v,op){
  if(op===535)return newTextureView(cmd,id,v,formats);
  const base=op===521||op===539?64:56;
  const {fmt,format,bpp,width,height,type,depth,mips,samples,volume,multi,aspect,dimension,size,slices,xr,xr64,astc,softwareAstc,physical}=textureLayout(cmd,v,base,op);
  check(cmd.allocated+physical<=cmd.capacity,'texture memory limit');
  let linear,placement;
  if(op===519){
    const heap=u64(v,40);
    if(heap&&(u32(v,base+36)&240)!==48){
      const owner=cmd.objects.get(heap);
      check(owner?.kind==='heap'&&!owner.shared,'private texture heap');
      // Automatic heaps may reuse offsets once makeAliasable is called,
      // before outstanding command buffers release the old texture ID.
      // Keep each generation alive on WebGPU until the guest destroys it.
      // Placement heaps still require explicit non-overlapping ranges.
      const offset=u64(v,48);
      if(owner.type===0)check(offset+size<=owner.length,'automatic heap range');
      else placement=cmd.place(heap,offset,size);
    }
  }else{
    const buffer=u64(v,32),offset=u64(v,40),pitch=u64(v,48),b=cmd.objects.get(buffer);
    const rowBytes=xr?(xr64?8:4):bpp;
    check(mips===1&&b?.kind==='buffer'&&offset%Math.max(4,rowBytes)===0&&pitch%rowBytes===0&&pitch>=width*rowBytes&&
      offset+(height-1)*pitch+width*rowBytes<=b.size,'linear texture extent');
    linear={id:buffer,offset,pitch};
    if(xr)Object.assign(linear,xrLayout(v,fmt,width,height,offset,pitch,b.size));
    // The final row may end at its last texel without trailing padding.
    if(op===539)check(!u64(v,56)||u64(v,56)>=(height-1)*pitch+width*bpp,'linear texture pitch');
    if(op===521){
      const surface=u32(v,56),plane=u32(v,60);
      cmd.log('IOSurface '+surface+' plane '+plane+' '+width+'x'+height+' format '+fmt);
      if(!plane&&surface){
        linear.surface=surface;
        if(cmd.memory.device?.display?.noteSurfaceClient?.(surface,cmd.memory.id)){
          linear.flushMultiClient=surface;
        }
        const half=fmt===115;
        const layout=v.byteLength===120||v.byteLength===160&&u32(v,124)===0&&
          u32(v,120)===(half?0x52476841:0x42475241)&&u32(v,128)===width&&u32(v,132)===height;
        if(layout&&type===2&&(half||fmt===80||fmt===81))
          linear.scanout=half?'rgba16float':'bgra8unorm';
      }
    }
  }
  const usage=(multi?0:GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST)|
    (fmt===43?0:GPUTextureUsage.TEXTURE_BINDING)|
    (fmt===43||volume||astc?0:GPUTextureUsage.RENDER_ATTACHMENT)|
    (!multi&&!astc&&storageFormats.has(format)?GPUTextureUsage.STORAGE_BINDING:0);
  // Everything else that shapes a color texture follows from its format.
  const pool=samples===1&&slices===1&&!volume&&!aspect&&!astc&&fmt!==43?[format,width,height,mips].join('/'):null;
  const place=linear?linear.id+'/'+linear.offset+'/'+linear.pitch:u64(v,40)+'/'+v.getBigUint64(48,true);
  const reused=pool&&cmd.takeTexture?.(pool,place);
  const handle=reused?.handle??cmd.gpu.createTexture({size:[width,height,volume?depth:slices],mipLevelCount:mips,
    sampleCount:samples,dimension,format,usage,viewFormats:compatibleViews(format)});
  const allocation={refs:1,format,width,height,depth,mips,slices,volume,bpp,astc,softwareAstc,handle,pool,place,stale:0};
  if(reused){
    allocation.stale=(1<<mips)-1;
    cmd._stale.set(allocation,allocation.stale);
    // A private texture never invalidates this, so only linear ones keep it.
    if(linear)allocation._linearSynced=reused.synced;
  }
  placement?.heap.placements.add(placement);
  cmd.objects.set(id,{kind:'texture',size:physical,softwareAstc,type,slices,baseSlice:0,baseMip:0,
    allocation,handle,width,height,depth,format,bpp,linear,mips,
    xr,xr64,xrSrgb:fmt===553,astc,alphaOnly:fmt===1,packed:fmt===43,placement,aspect,samples,volume,glass:type===2&&(!!astc||glassFormats.has(fmt))});
  cmd.allocated+=physical;
  if(linear?.flushMultiClient&&!cmd.memory.device?._restoring)return cmd.memory.device?.flushResidentSurface?.(linear.flushMultiClient);
}

// MTLSamplerDescriptor values from the guest. The RGFX sampler-state
// completion carries the guest-owned identity, never a native GPU pointer.
export function sampler(cmd,id,v,seq){
  const cmp=u32(v,52);
  check((v.byteLength===72||(v.byteLength===80&&!u32(v,72)&&!u32(v,76)))&&
    !(u32(v,68)&~5)&&cmp<=7,'unsupported sampler');
  const maxAnisotropy=u32(v,56);
  const edge='clamp-to-edge',filter=['nearest','linear'],address=[edge,edge,'repeat','mirror-repeat',edge,edge];
  const minFilter=filter[u32(v,24)],magFilter=filter[u32(v,28)],mips=u32(v,32);
  const s=u32(v,36),t=u32(v,40),r=u32(v,44),addressModeU=address[s],addressModeV=address[t],addressModeW=address[r]||edge;
  check(minFilter&&magFilter&&mips<=2&&addressModeU&&addressModeV,'sampler modes');
  const lodMinClamp=mips?v.getFloat32(60,true):0,lodMaxClamp=mips?v.getFloat32(64,true):0;
  check(Number.isFinite(lodMaxClamp)&&lodMinClamp>=0&&lodMinClamp<=lodMaxClamp,'sampler LOD');
  const normalized=!!(u32(v,68)&1);
  check(normalized||(!mips&&addressModeU==='clamp-to-edge'&&addressModeV==='clamp-to-edge'&&minFilter===magFilter),'pixel sampler');
  check(maxAnisotropy===1||maxAnisotropy>1&&maxAnisotropy<=16&&mips===2&&
    minFilter==='linear'&&magFilter==='linear','anisotropic filtering');
  const descriptor={addressModeU,addressModeV,addressModeW,minFilter,magFilter,maxAnisotropy,
    mipmapFilter:mips===2?'linear':'nearest',lodMinClamp,lodMaxClamp};
  if(cmp){
    const cmpNames=['never','less','equal','less-equal','greater','not-equal','greater-equal','always'];
    descriptor.compare=cmpNames[cmp];
  }
  // Samplers are immutable. Share equal ones, so their bind groups match too.
  const made=recent(samplers,cmd.gpu),key=JSON.stringify(descriptor);
  const state=made.get(key)??cmd.gpu.createSampler(descriptor);
  made.put(key,state);
  const flags=addressFlags(s,t,u32(v,48),magFilter==='linear');
  cmd.objects.set(id,{kind:'sampler',state,normalized,mips,descriptor,addressFlags:flags,size:0});
  const reply=event(1028,seq,32);
  view(reply).setBigUint64(24,BigInt(id),true);
  return reply;
}
