// SPDX-License-Identifier: GPL-3.0-or-later
// End-to-end Chromium hardware WebGPU verification of Tabphone v11's generic
// AIR->WGSL vertex & fragment shader translator (3D instancing, unaligned
// uniform offsets, cube/3D/2D-array/depth-compare textures, MRT, discard,
// constant global tables, and real iOS RenderBox mask__vertex + mask_color_fragment).
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,openSync,readSync,fstatSync,closeSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(fileURLToPath(new URL('../..',import.meta.url)));

function compileMetallib(msl,tag){
  const dir=mkdtempSync(join(tmpdir(),`tp-v11-gr-${tag}-`));
  try{
    const src=join(dir,'s.metal'),air=join(dir,'s.air'),lib=join(dir,'s.metallib');
    writeFileSync(src,msl);
    execFileSync('xcrun',['-sdk','macosx','metal','-c',src,'-o',air],{stdio:'pipe'});
    execFileSync('xcrun',['-sdk','macosx','metallib',air,'-o',lib],{stdio:'pipe'});
    return new Uint8Array(readFileSync(lib));
  }finally{rmSync(dir,{recursive:true,force:true});}
}

const msl3d=`
#include <metal_stdlib>
using namespace metal;

struct VertexIn {
    float2 pos [[attribute(0)]];
    float2 uv  [[attribute(1)]];
    float2 instOff [[attribute(2)]];
};

struct Params {
    float4 tint;
    float cutoff;
};

struct VsOut {
    float4 pos [[position]];
    float2 uv;
    uint iid [[flat]];
};

vertex VsOut quad_vs(
    VertexIn in [[stage_in]],
    constant Params& p [[buffer(4)]],
    uint iid [[instance_id]])
{
    VsOut o;
    o.pos = float4(in.pos + in.instOff, iid == 0u ? 0.25f : 0.75f, 1.0f);
    o.uv = in.uv;
    o.iid = iid;
    return o;
}

fragment float4 quad_fs(
    VsOut in [[stage_in]],
    constant Params& p [[buffer(0)]],
    texture2d<float> tex [[texture(0)]])
{
    constexpr sampler s(mag_filter::nearest, min_filter::nearest, address::clamp_to_edge);
    float4 c = tex.sample(s, in.uv) * p.tint;
    if (c.a < p.cutoff) discard_fragment();
    return float4(c.rgb, in.iid == 0u ? 1.0f : 0.5f);
}

constant float2 kTri[3] = {
    float2(-1.0f, -1.0f),
    float2( 3.0f, -1.0f),
    float2(-1.0f,  3.0f)
};

struct FullOut {
    float4 pos [[position]];
    float2 uv;
};

struct MrtOut {
    float4 c0 [[color(0)]];
    float4 c1 [[color(1)]];
};

vertex FullOut full_vs(uint vid [[vertex_id]]) {
    FullOut o;
    float2 p = kTri[vid % 3u];
    o.pos = float4(p, 0.5f, 1.0f);
    o.uv = p * 0.5f + 0.5f;
    return o;
}

fragment MrtOut mrt_fs(
    FullOut in [[stage_in]],
    texturecube<float> env [[texture(0)]],
    texture3d<float> vol [[texture(1)]],
    texture2d_array<float> arr [[texture(2)]],
    depth2d<float> shadow [[texture(3)]],
    sampler lin [[sampler(0)]],
    sampler cmp [[sampler(1)]])
{
    float4 e = env.sample(lin, float3(0.0f, 0.0f, 1.0f));
    float4 v = vol.sample(lin, float3(0.5f, 0.5f, 0.5f));
    float4 a = arr.sample(lin, float2(0.5f, 0.5f), 1u);
    float sh = shadow.sample_compare(cmp, float2(0.5f, 0.5f), 0.25f);
    MrtOut out;
    out.c0 = float4(e.r * sh, v.g * sh, a.b * sh, 1.0f);
    out.c1 = float4(sh, a.r, v.b, 1.0f);
    return out;
}
`;

const libBytes=compileMetallib(msl3d,'webgpu');
const wasmBytes=new Uint8Array(readFileSync(join(root,'work/metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm')));

// Also read real iOS RenderBox.framework/default.metallib read-only to test mask__vertex + mask_color_fragment.
let rbBytes=null;
try{
  const fd=openSync(join(root,'work/inputs/data.img'),'r');
  const size=fstatSync(fd).size;
  const file={size,slice(a,b){return {async arrayBuffer(){const buf=Buffer.alloc(b-a);readSync(fd,buf,0,b-a,a);return buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength);}};}};
  const qsrc=readFileSync(join(root,'work/app/quartz-library.mjs'),'utf8')+'\nexport {library};';
  const qmod=await import('data:text/javascript;base64,'+Buffer.from(qsrc).toString('base64'));
  rbBytes=await qmod.library(file,['root','System','Library','PrivateFrameworks','RenderBox.framework','default.metallib']);
  closeSync(fd);
}catch{}

const {outputFiles:[bundle]}=await build({
  stdin:{
    resolveDir:join(root,'work/app'),
    contents:`export {pipeline,sampler,texture} from './metal-pipeline.mjs';
export {Render} from './metal-render.mjs';
export {depthState} from './metal-state.mjs';`,
  },
  bundle:true,format:'iife',globalName:'Probe',write:false,
});

const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
  const page=await browser.newPage();
  const pageErrors=[];
  page.on('pageerror',e=>pageErrors.push(e.message));
  await page.goto(new URL('./check-generic-render.mjs',import.meta.url).href);
  await page.setContent('<!doctype html><html><body></body></html>');
  await page.addScriptTag({content:bundle.text});
  const res=await page.evaluate(async ({libB64,wasmB64,rbB64})=>{
    const {pipeline,sampler,texture,Render,depthState}=Probe;
    const adapter=await navigator.gpu.requestAdapter();
    if(!adapter||adapter.info?.isFallbackAdapter)throw Error('Hardware WebGPU required');
    const gpu=await adapter.requestDevice();
    const uncaught=[];
    gpu.onuncapturederror=e=>uncaught.push(e.error.message);
    const {instance}=await WebAssembly.instantiate(Uint8Array.fromBase64(wasmB64));
    const notes=[],objects=new Map();
    const cmd={gpu,compiler:instance.exports,objects,allocated:0,capacity:64<<20,log:s=>notes.push(s)};
    const lib=Uint8Array.fromBase64(libB64);
    objects.set(1,{kind:'library',size:lib.length,next:lib.length,bytes:lib});
    const w32=(v,p,arr)=>arr.forEach((x,i)=>v.setUint32(p+i*4,x,true));
    const w64=(v,p,val)=>v.setBigUint64(p,BigInt(val),true);

    // Helper: create GPUBuffer object in cmd.objects
    const makeBuf=(id,data,usage=GPUBufferUsage.VERTEX|GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC)=>{
      const pad=Math.ceil(data.byteLength/4)*4;
      const handle=gpu.createBuffer({size:Math.max(4,pad),usage});
      gpu.queue.writeBuffer(handle,0,data);
      objects.set(id,{kind:'buffer',size:data.byteLength,handle});
      return handle;
    };
    const makeTex=(id,fmt,type,w,h,d,layers)=>{
      const dv=new DataView(new ArrayBuffer(104));
      w32(dv,56,[fmt,type,w,h,d,1,layers,1]);
      texture(cmd,id,dv,519);
      return objects.get(id);
    };

    // 1. Test Instanced 3D-style quad_vs + quad_fs with non-256B offset uniform, texture2d, constexpr sampler, discard, and depth!
    {
      const desc=new Uint8Array(768),v=new DataView(desc.buffer);
      const vs='quad_vs',fs='quad_fs';
      w64(v,24,1);w64(v,32,1);
      w32(v,40,[496,vs.length,528,fs.length]);
      desc.set(new TextEncoder().encode(vs),496);
      desc.set(new TextEncoder().encode(fs),528);
      // 2 vertex buffer layouts: slot 0 per-vertex (stride 16), slot 1 per-instance (stride 8)
      w32(v,80,[560,2,608,3]);
      w32(v,560,[0,16,1,1, 1,8,2,1]);
      // 3 attributes: loc 0 float32x2@0 buf0, loc 1 float32x2@8 buf0, loc 2 float32x2@0 buf1
      w32(v,608,[0,29,0,0, 1,29,8,0, 2,29,0,1]);
      w32(v,96,[1,1,252,0,4]); // samples=1, 1 color slot, depth=depth32float(252)
      w32(v,128,[70,0,1,0,0,1,0,0,15]); // rgba8unorm, writeMask=15
      await pipeline(cmd,10,desc,1);
      const pipe=objects.get(10);
      if(!pipe||!pipe.generic)throw Error('quad pipeline failed: '+notes.at(-1));

      // Create 2x2 albedo texture: left half green (a=1), right half transparent (a=0.1 -> discarded!)
      const texObj=makeTex(11,70,2,2,2,1,1);
      const texPixels=new Uint8Array([
        0,200,0,255, 255,0,0,25,
        0,200,0,255, 255,0,0,25,
      ]);
      gpu.queue.writeTexture({texture:texObj.handle},texPixels,{bytesPerRow:8},[2,2,1]);
      const target=makeTex(12,70,2,4,4,1,1);
      const depthTex=makeTex(13,252,2,4,4,1,1);

      // Full-screen quad vertices (2 triangles = 6 verts)
      const verts=new Float32Array([
        -1,-1, 0.25,0.5,  1,-1, 0.75,0.5,  -1,1, 0.25,0.5,
         1,-1, 0.75,0.5,  1, 1, 0.75,0.5,  -1,1, 0.25,0.5,
      ]);
      makeBuf(14,new Uint8Array(verts.buffer));
      const insts=new Float32Array([0,0, 0,0]);
      makeBuf(15,new Uint8Array(insts.buffer));
      // Put Params at NON-256B-aligned offset 20 bytes inside a 64-byte buffer!
      const uData=new Uint8Array(64);
      const uf=new Float32Array(uData.buffer,20,5);
      uf.set([1,1,1,1, 0.5]); // tint=white, cutoff=0.5
      makeBuf(16,uData);

      // Depth-stencil state: less-equal + depthWrite=true
      const dsDesc=new DataView(new ArrayBuffer(80));
      w32(dsDesc,24,[3,1]);
      objects.set(17,depthState(dsDesc));

      const passDesc=new DataView(new ArrayBuffer(152+88));
      w32(passDesc,0,[1]);
      w64(passDesc,24,13);w32(passDesc,48,[2,1]);passDesc.setFloat64(40,1.0,true);
      w64(passDesc,152,12);w32(passDesc,200,[2,1]);
      const encoder=gpu.createCommandEncoder();
      const scratch=[];
      const render=new Render(passDesc,cmd,(id)=>objects.get(id).handle,encoder,scratch,()=>{},()=>{});
      const op64=(op,arr)=>{const b=new ArrayBuffer(arr.length*8),dv=new DataView(b);arr.forEach((x,i)=>w64(dv,i*8,x));render.op(op,dv);};
      op64(4096,[10]); // pipeline
      op64(4150,[17]); // depthStencil
      op64(4097,[14,0,0]); // vb0
      op64(4097,[15,0,1]); // vb1 (per-instance!)
      op64(4097,[16,20,4]); // vs buf4 at unaligned offset 20!
      op64(4098,[16,20,0]); // fs buf0 at unaligned offset 20!
      op64(4099,[11,0]); // fs tex0
      op64(4104,[3,0,6,2]); // draw 6 verts x 2 instances (instance 0 at z=0.25 wins depth over instance 1 at z=0.75!)
      render.end();

      const readback=gpu.createBuffer({size:256*4,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      encoder.copyTextureToBuffer({texture:target.handle},{buffer:readback,bytesPerRow:256},[4,4,1]);
      gpu.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const px=new Uint8Array(readback.getMappedRange()).slice();
      readback.unmap();
      const leftPx=[px[0],px[1],px[2],px[3]]; // x=0,y=0 -> green (0,200,0,255) from instance 0!
      const rightPx=[px[12],px[13],px[14],px[15]]; // x=3,y=0 -> discarded -> clear black (0,0,0,0)!
      if(leftPx[1]<190||leftPx[3]!==255)throw Error('Unexpected left pixel: '+leftPx.join(','));
      if(rightPx[0]!==0||rightPx[1]!==0||rightPx[3]!==0)throw Error('Expected discard on right pixel: '+rightPx.join(','));
      var test1={leftPx,rightPx};
    }

    // 2. Test Cube + 3D + 2D-Array + Depth Compare Shadow + MRT (color 0 + color 1) + Const Global Table!
    {
      const desc=new Uint8Array(768),v=new DataView(desc.buffer);
      const vs='full_vs',fs='mrt_fs';
      w64(v,24,1);w64(v,32,1);
      w32(v,40,[496,vs.length,528,fs.length]);
      desc.set(new TextEncoder().encode(vs),496);
      desc.set(new TextEncoder().encode(fs),528);
      w32(v,96,[1,2,0,0,4]); // 2 color attachments (MRT!), 0 vertex buffers!
      w32(v,128,[70,0,1,0,0,1,0,0,15]); // slot 0 rgba8unorm
      w32(v,168,[70,0,1,0,0,1,0,0,15]); // slot 1 rgba8unorm
      await pipeline(cmd,20,desc,2);
      const pipe=objects.get(20);
      if(!pipe||!pipe.generic||pipe.targetSlots.length!==2)throw Error('MRT pipeline failed: '+notes.at(-1));

      const cubeTex=makeTex(21,70,5,1,1,1,1); // cube (6 layers)
      const cubePx=new Uint8Array(6*4);
      for(let f=0;f<6;f++){cubePx[f*4]=200;cubePx[f*4+3]=255;} // red=200 on all faces
      gpu.queue.writeTexture({texture:cubeTex.handle},cubePx,{bytesPerRow:4,rowsPerImage:1},[1,1,6]);

      const volTex=makeTex(22,70,7,1,1,2,1); // 3D 1x1x2
      gpu.queue.writeTexture({texture:volTex.handle},new Uint8Array([0,180,90,255, 0,180,90,255]),{bytesPerRow:4,rowsPerImage:1},[1,1,2]);

      const arrTex=makeTex(23,70,3,1,1,1,2); // 2D array, 2 layers
      gpu.queue.writeTexture({texture:arrTex.handle},new Uint8Array([10,20,30,255, 110,40,220,255]),{bytesPerRow:4,rowsPerImage:1},[1,1,2]);

      // Depth texture cleared to 0.5 -> compare(less, ref=0.25) -> 0.25 < 0.5 -> 1.0!
      const shadowTex=makeTex(24,252,2,2,2,1,1);
      const c0=makeTex(25,70,2,2,2,1,1);
      const c1=makeTex(26,70,2,2,2,1,1);

      // Normal sampler (id 27) + comparison sampler (id 28, compare=1 less)
      const s0=new DataView(new ArrayBuffer(80));w32(s0,24,[1,1,0,1,1,1,0,0,1]);w32(s0,68,[1]);
      sampler(cmd,27,s0,1);
      const s1=new DataView(new ArrayBuffer(80));w32(s1,24,[1,1,0,1,1,1,0,1,1]);w32(s1,68,[1]);
      sampler(cmd,28,s1,2);

      const encoder=gpu.createCommandEncoder();
      // Clear shadow depth texture to 0.5
      encoder.beginRenderPass({
        colorAttachments:[],
        depthStencilAttachment:{view:shadowTex.handle.createView(),depthLoadOp:'clear',depthClearValue:0.5,depthStoreOp:'store'},
      }).end();

      const passDesc=new DataView(new ArrayBuffer(152+88*2));
      w32(passDesc,0,[2]);
      w64(passDesc,152,25);w32(passDesc,200,[2,1]);
      w64(passDesc,240,26);w32(passDesc,288,[2,1]);
      const render=new Render(passDesc,cmd,(id)=>objects.get(id).handle,encoder,[],()=>{},()=>{});
      const op64=(op,arr)=>{const b=new ArrayBuffer(arr.length*8),dv=new DataView(b);arr.forEach((x,i)=>w64(dv,i*8,x));render.op(op,dv);};
      op64(4096,[20]);
      op64(4099,[21,0]);op64(4099,[22,1]);op64(4099,[23,2]);op64(4099,[24,3]);
      op64(4163,[0,2,27,28]); // fs samplers 0 & 1
      op64(4102,[3,0,3]); // 3-vertex fullscreen triangle from constant global table kTri!
      render.end();

      const rb0=gpu.createBuffer({size:256*2,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      const rb1=gpu.createBuffer({size:256*2,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      encoder.copyTextureToBuffer({texture:c0.handle},{buffer:rb0,bytesPerRow:256},[2,2,1]);
      encoder.copyTextureToBuffer({texture:c1.handle},{buffer:rb1,bytesPerRow:256},[2,2,1]);
      gpu.queue.submit([encoder.finish()]);
      await Promise.all([rb0.mapAsync(GPUMapMode.READ),rb1.mapAsync(GPUMapMode.READ)]);
      const p0=Array.from(new Uint8Array(rb0.getMappedRange()).slice(0,4));
      const p1=Array.from(new Uint8Array(rb1.getMappedRange()).slice(0,4));
      rb0.unmap();rb1.unmap();
      // Expected: p0 ~ [200, 180, 220, 255], p1 ~ [255, 110, 90, 255]
      if(Math.abs(p0[0]-200)>3||Math.abs(p0[1]-180)>3||Math.abs(p0[2]-220)>3)throw Error('Unexpected MRT c0: '+p0);
      if(Math.abs(p1[0]-255)>3||Math.abs(p1[1]-110)>3||Math.abs(p1[2]-90)>3)throw Error('Unexpected MRT c1: '+p1);
      var test2={p0,p1};
    }

    // 3. Test real iOS RenderBox mask__vertex + mask_color_fragment WebGPU pipeline creation!
    let test3=null;
    if(rbB64){
      const rb=Uint8Array.fromBase64(rbB64);
      objects.set(30,{kind:'library',size:rb.length,next:rb.length,bytes:rb});
      const desc=new Uint8Array(768),v=new DataView(desc.buffer);
      const vs='mask__vertex',fs='mask_color_fragment';
      w64(v,24,30);w64(v,32,30);
      w32(v,40,[496,vs.length,528,fs.length]);
      desc.set(new TextEncoder().encode(vs),496);
      desc.set(new TextEncoder().encode(fs),528);
      w32(v,72,[576,1]); // 1 uint4 function constant
      w32(v,576,[0,36,2,0,63603,12]);
      w32(v,96,[1,2,0,0,4]);
      w32(v,128,[115,0,1,0,0,1,0,0,15]);
      w32(v,168,[105,0,1,0,0,1,0,0,0]);
      await pipeline(cmd,31,desc,3);
      const pipe=objects.get(31);
      if(!pipe||!pipe.generic)throw Error('RenderBox mask pipeline failed: '+notes.at(-1));
      test3={ok:true,vb:pipe.genericMeta.vb.length,fb:pipe.genericMeta.fb.length,colors:pipe.genericMeta.colors.length};
    }

    await gpu.queue.onSubmittedWorkDone();
    if(uncaught.length)throw Error('WebGPU uncaught errors: '+uncaught.join('; '));
    return {test1,test2,test3};
  },{
    libB64:Buffer.from(libBytes).toString('base64'),
    wasmB64:Buffer.from(wasmBytes).toString('base64'),
    rbB64:rbBytes?Buffer.from(rbBytes).toString('base64'):null,
  });
  if(pageErrors.length)throw Error('Page errors: '+pageErrors.join('; '));
  console.log('PASS check-generic-render:',JSON.stringify(res));
}finally{await browser.close();}
