// Exercise the two-plane IOSurface path and the compositor compute kernels.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import path from 'node:path';

const {outputFiles:[code]}=await build({stdin:{
  resolveDir:fileURLToPath(new URL('.',import.meta.url)),
  contents:"export {computePipeline,Compute} from './metal-compute.mjs';export {texture} from './metal-pipeline.mjs';export {transferTexture} from './metal-render.mjs';export {gpuView,sampledView} from './metal-view.mjs';export {generateMips} from './metal-mips.mjs';export {syncXR} from './metal-xr.mjs';export {quartzLibrary} from './quartz-library.mjs';"
},bundle:true,format:'iife',globalName:'ImageTest',write:false});
const browser=await chromium.launch({channel:process.env.CHROME?undefined:'chromium',chromiumSandbox:true,
  executablePath:process.env.CHROME||undefined});
try{
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',req=>{if(/^https?:/.test(req.url()))errors.push('Unexpected request');});
  await page.goto(new URL('../Tabphone.html',import.meta.url).href);
  await page.addScriptTag({content:code.text});
  await page.evaluate(()=>{document.querySelector('#picker').onchange=null;});
  await page.setInputFiles('#picker',path.resolve(process.argv[2]));
  const results=await page.evaluate(async()=>{
    const {computePipeline,Compute,texture,gpuView,sampledView,generateMips,syncXR,quartzLibrary}=ImageTest;
    const adapter=await navigator.gpu.requestAdapter();
    const astc=['texture-compression-astc','texture-compression-unaligned'];
    const compressed=astc.every(f=>adapter.features.has(f));
    const unorm16=adapter.features.has('texture-formats-tier1');
    const requiredFeatures=compressed?[...astc]:[];
    if(unorm16)requiredFeatures.push('texture-formats-tier1');
    const gpu=await adapter.requestDevice({requiredFeatures});
    const bytes=await quartzLibrary(document.querySelector('#picker').files[0]);
    const wasm=Uint8Array.fromBase64(document.getElementById('metal-wasm').textContent);
    const {instance}=await WebAssembly.instantiate(wasm);
    const results={},objects=new Map(),notes=[];
    const cmd={compiler:instance.exports,gpu,objects,log:s=>notes.push(s)};
    objects.set(1,{kind:'library',size:bytes.length,next:bytes.length,bytes});

    const check=(ok,message)=>{if(!ok)throw Error(message);};
    gpu.pushErrorScope('validation');
    const encoder=gpu.createCommandEncoder(),scratch=[];
    const reserve=()=>{},sync=()=>{};
    const buffer=(id,size,data)=>{
      const handle=gpu.createBuffer({size,usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});
      objects.set(id,{kind:'buffer',handle,size,at:id*1024});
      if(data)gpu.queue.writeBuffer(handle,0,data);
      return handle;
    };
    const get=(id,offset,n)=>{
      const b=objects.get(id);
      check(b?.kind==='buffer'&&offset+n<=b.size,'invalid test buffer');
      return b.handle;
    };
    const read=gpu.createBuffer({size:32768,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
    const dispatch=async(name,threads,grid,buffers,textures)=>{
      const data=new Uint8Array(160),v=new DataView(data.buffer);
      v.setUint32(24,1,true);v.setUint32(32,96,true);v.setUint32(36,name.length,true);
      data.set(new TextEncoder().encode(name),96);
      objects.delete(2);
      await computePipeline(cmd,2,data,1);
      const c=new Compute(new DataView(new ArrayBuffer(0)),cmd,get,encoder,scratch,sync,reserve);
      c.kernel=objects.get(2);
      check(c.kernel,notes.at(-1));
      c.buffers=buffers;c.textures=textures;
      const op=(n,args)=>c.op(n,new DataView(new BigUint64Array(args.map(BigInt)).buffer));
      if(c.kernel.luma)op(8201,[threads[0]*threads[1]*16,0]);
      await op(8205,[...grid,1,...threads,1]);
    };

    // Seven pixels per row. Preserve all padding and exercise XR10
    // values below zero and above one in the last column.
    const input=new Uint8Array(128).fill(91),pixels=new DataView(input.buffer);
    for(let y=0;y<2;y++)for(let x=0;x<7;x++){
      pixels.setUint32(4+y*32+x*4,x===6?1023<<20:894<<20|384<<10|384,true);
      input[80+y*12+x]=x===6?13:255;
    }
    const packed=buffer(3,128,input);
    const desc=new DataView(new ArrayBuffer(160));
    for(const [p,n] of [[32,3],[40,4],[48,32],[56,1],[64,550],[68,2],[72,7],[76,2],[80,1],[84,1],
        [88,1],[92,1],[120,0x62336138],[124,2],[128,7],[132,2],[136,80],[144,12]])desc.setUint32(p,n,true);
    cmd.capacity=1<<20;cmd.allocated=0;
    texture(cmd,4,desc,521);
    const xr=objects.get(4);
    syncXR(cmd,xr,false,get,encoder,scratch,reserve);
    syncXR(cmd,xr,true,get,encoder,scratch,reserve);
    encoder.copyBufferToBuffer(packed,0,read,0,128);
    // Each group sums five columns of a single row. The second kernel
    // combines the two float4s, using the first result before CPU readback.
    buffer(5,32,new Uint32Array([1,6|(2<<16),1,2]));
    const sums=buffer(6,64);
    await dispatch('compute_average_luma',[2,1],[1,2],[[5,0],,[6,0]],[xr]);
    await dispatch('compute_sum_luma',[2,1],[1,1],[[5,0],[6,0],[6,32]],[]);
    encoder.copyBufferToBuffer(sums,0,read,128,48);

    const make=mips=>({kind:'texture',width:32,height:32,baseMip:0,mips,samples:1,slices:1,
      format:'rgba8unorm',glass:true,handle:gpu.createTexture({size:[32,32],format:'rgba8unorm',mipLevelCount:mips,
        usage:GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT})});
    const src=make(1),dst=make(3);
    const color=0xff804020;
    gpu.queue.writeTexture({texture:src.handle},new Uint32Array(1024).fill(color),{bytesPerRow:128},[32,32]);
    buffer(7,32);
    let params=new Uint16Array([0,0,0,0,0,0,31,31,32,32,16,16,1,256,0,0]);
    cmd.memory={read:async()=>new Uint8Array(params.buffer)};
    const capture=(mip,offset)=>{
      const n=32>>mip;
      encoder.copyTextureToBuffer({texture:dst.handle,mipLevel:mip},{buffer:read,offset,bytesPerRow:256},[n,n]);
    };
    await dispatch('variable_blur_copy_base_mip_compute',[20,20],[1,1],[[7,0]],[src,dst]);
    capture(0,256);capture(1,8448);
    params=new Uint16Array([1,2,8,8,0,0,0,0]);
    new Float32Array(params.buffer,8).set([1/8,1/8]);
    for(const [i,suffix] of ['','_agx2'].entries()){
      await dispatch('variable_blur_downsample_compute'+suffix,[8,8],[1,1],[[7,0]],[dst,dst]);
      capture(2,12544+i*2048);
    }
    // Feed the expanded Metal A8 view into the same luminance reduction.
    const mask={kind:'texture',width:7,height:2,mips:1,samples:1,slices:1,format:'r8unorm',
      alphaOnly:true,handle:gpu.createTexture({size:[7,2],format:'r8unorm',
        usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING})};
    gpu.queue.writeTexture({texture:mask.handle},new Uint8Array(14).fill(255),{bytesPerRow:7},[7,2]);
    const render={cmd,encoder,scratch,reserve};
    const maskView=sampledView(render,mask);
    check(maskView===sampledView(render,mask),'A8 view cache');
    const second=sampledView(render,{...mask});
    check(second!==maskView&&scratch.sampleTextures.size===2,'distinct A8 views per pass');
    const expanded={...mask,alphaOnly:false,format:'rgba8unorm',handle:{createView:()=>maskView}};
    await dispatch('compute_average_luma',[2,1],[1,2],[[5,0],,[6,0]],[expanded]);
    encoder.copyBufferToBuffer(sums,0,read,176,32);
    const old=scratch.length;
    sampledView({cmd,encoder,scratch,reserve},mask);
    check(scratch.length===old,'A8 scratch reused between passes');
    // Opaque XR10 reads exactly one for alpha, even if the top bits of
    // the guest word are unused. A render writes them as ones.
    desc.setUint32(64,554,true);desc.setUint32(120,0x77333072,true);desc.setUint32(124,0,true);
    texture(cmd,8,desc,521);
    const opaque=objects.get(8);
    syncXR(cmd,opaque,false,get,encoder,scratch,reserve);
    syncXR(cmd,opaque,true,get,encoder,scratch,reserve);
    encoder.copyBufferToBuffer(packed,4,read,208,28);
    if(compressed)for(const edge of [4,8]){
      // Real app-launch dimensions and both VectorKit block footprints.
      const pitch=Math.ceil(1170/edge)*16;
      const blocks=new Uint32Array(pitch*Math.ceil(2532/edge)/4);
      for(let i=0;i<blocks.length;i+=4){
        // ASTC LDR void-extent blocks, opaque red except for a blue tail.
        blocks.set([0xfffffdfc,0xffffffff,0xffff,0xffff0000],i);
      }
      blocks.set([0,0xffffffff],blocks.length-2);
      const id=edge===4?9:30;
      buffer(id,blocks.byteLength,blocks);
      const d=new DataView(new ArrayBuffer(104));
      [edge===4?204:212,2,1170,2532,1,1,1,1,1,0,0x05040302,0].forEach((n,i)=>d.setUint32(56+i*4,n,true));
      cmd.capacity=8<<20;
      texture(cmd,id+1,d,519);
      const t=objects.get(id+1);
      check(t.size===blocks.byteLength,'ASTC allocation');
      const region=new BigUint64Array([id,id+1,0,pitch,blocks.byteLength,1170,2532,1,0,0,0,0,0].map(BigInt));
      ImageTest.transferTexture(12289,new DataView(region.buffer),objects,get,encoder,sync,reserve);
      const shader=gpu.createShaderModule({code:`
        @group(0) @binding(0) var src:texture_2d<f32>;
        @group(0) @binding(1) var<storage,read_write> dst:array<u32>;
        @compute @workgroup_size(1) fn main(){
          dst[0]=pack4x8unorm(textureLoad(src,vec2i(0),0));
          dst[1]=pack4x8unorm(textureLoad(src,vec2i(1169,2531),0));
          dst[2]=textureDimensions(src).x;
        }`});
      const pipe=gpu.createComputePipeline({layout:'auto',compute:{module:shader,entryPoint:'main'}});
      const out=gpu.createBuffer({size:12,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
      const group=gpu.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[
        {binding:0,resource:sampledView(render,t)},{binding:1,resource:{buffer:out}}]});
      const pass=encoder.beginComputePass();
      pass.setPipeline(pipe);pass.setBindGroup(0,group);pass.dispatchWorkgroups(1);pass.end();
      encoder.copyBufferToBuffer(out,0,read,edge===4?240:18000,12);
    }
    // QuartzCore can use RGBA16Unorm while the map is on screen. Exercise
    // the Metal allocation, view, attachment and actual normalized bytes.
    if(unorm16){
      const d=new DataView(new ArrayBuffer(104));
      [110,2,4,4,1,3,1,1].forEach((n,i)=>d.setUint32(56+i*4,n,true));
      texture(cmd,11,d,519);
      const target=objects.get(11);
      check(target.size===168&&target.bpp===8&&target.glass,'RGBA16Unorm allocation');
      const view=new DataView(new ArrayBuffer(72));
      view.setBigUint64(24,11n,true);
      view.setUint32(40,110,true);
      texture(cmd,12,view,535);
      const alias=objects.get(12);
      check(alias.glass&&alias.format==='rgba16unorm','RGBA16Unorm view');
      const pass=encoder.beginRenderPass({colorAttachments:[{view:gpuView(alias,0,1),
        loadOp:'clear',storeOp:'store',clearValue:[0,1/3,2/3,1]}]});
      pass.end();
      encoder.copyTextureToBuffer({texture:target.handle},{buffer:read,offset:17408,bytesPerRow:256},[1,1]);
      generateMips(cmd,encoder,alias,reserve,scratch,reserve);
      const filtered=sampledView(render,alias);
      check(filtered===sampledView(render,alias),'RGBA16Unorm view reuse');
      const shader=gpu.createShaderModule({code:`
        @group(0) @binding(0) var src:texture_2d<f32>;
        @group(0) @binding(1) var linearFilter:sampler;
        @group(0) @binding(2) var<storage,read_write> dst:vec4f;
        @compute @workgroup_size(1) fn main(){
          dst=textureSampleLevel(src,linearFilter,vec2f(0.5),1.5);
        }`});
      const pipe=gpu.createComputePipeline({layout:'auto',compute:{module:shader,entryPoint:'main'}});
      const out=gpu.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
      const group=gpu.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[
        {binding:0,resource:filtered},
        {binding:1,resource:gpu.createSampler({minFilter:'linear',magFilter:'linear',mipmapFilter:'linear'})},
        {binding:2,resource:{buffer:out}}]});
      const sample=encoder.beginComputePass();
      sample.setPipeline(pipe);sample.setBindGroup(0,group);sample.dispatchWorkgroups(1);sample.end();
      encoder.copyBufferToBuffer(out,0,read,17424,16);
    }
    gpu.queue.submit([encoder.finish()]);
    const error=await gpu.popErrorScope();
    check(!error,error?.message);
    await read.mapAsync(GPUMapMode.READ);
    const out=read.getMappedRange(),words=new Uint32Array(out);
    if(unorm16)check(new Uint16Array(out,17408,4).every((n,i)=>n===i*21845),'RGBA16Unorm channels');
    if(unorm16)check(new Float32Array(out,17424,4).every((n,i)=>Math.abs(n-i/3)<0.001),'RGBA16Unorm filtered mips');
    check(new Uint8Array(out,0,128).every((v,i)=>v===input[i]),'XR10 planes or padding');
    const rgba=new Float32Array(out,128,12);
    check([5,0,0,5,5,0,0,5,10,0,0,10].every((v,i)=>rgba[i]===v),'luma '+rgba);
    const maskSums=new Float32Array(out,176,8);
    check([0,0,0,5,0,0,0,5].every((v,i)=>maskSums[i]===v),'A8 lanes '+maskSums);
    for(let i=0;i<7;i++)check(words[52+i]===(pixels.getUint32(4+i*4,true)|0xc0000000)>>>0,'BGR10_XR');
    if(compressed)for(const i of [60,4500])check(words[i]===0xff0000ff&&words[i+1]===0xffff0000&&words[i+2]===1170,
      'ASTC samples '+[...words.slice(i,i+3)].map(x=>x.toString(16)));
    for(const [mip,offset] of [[0,256],[1,8448],[2,12544],[2,14592]]){
      const size=32>>mip;
      for(let y=0;y<size;y++)for(let x=0;x<size;x++){
        const actual=words[offset/4+y*64+x];
        check(actual===color,'tile '+[mip,x,y,actual.toString(16)]);
      }
    }
    read.unmap();gpu.destroy();
    return 'Both XR10 formats, A8 lanes, two luma stages and three imageblock kernels verified. '+
      (unorm16?'RGBA16Unorm verified. ':'RGBA16Unorm unavailable, skipped. ')+
      (compressed?'ASTC 4x4 and 8x8 at 1170x2532 verified.':'Unaligned ASTC unavailable, skipped.');
  });
  assert.deepEqual(errors,[]);
  console.log(results);
}finally{await browser.close();}
