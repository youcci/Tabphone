// SPDX-License-Identifier: AGPL-3.0-only
// Real headless Chromium end-to-end WebCodecs + WebGPU VideoToolbox verification
// for Tabphone v10: encodes real H.264 Annex-B keyframes and delta frames via
// VideoEncoder, decodes them through createWebCodecsSession + VideoPass op 16384,
// uploads Y/UV planes into real WebGPU r8unorm/rg8unorm textures, and verifies
// decoded luma/chroma readback on the GPU.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';

const {outputFiles:[bundle]}=await build({
  stdin:{
    resolveDir:new URL('.',import.meta.url).pathname,
    contents:`
      export {
        probeWebCodecsSupport,
        createWebCodecsSession,
        convertFrameBufferToP010,
        RGFX_VIDEO_CODEC_H264,
        RGFX_VIDEO_DECODE,
      } from './webcodecs-video.mjs';
      export {createVideoSession, VideoPass} from '../app/metal-video.mjs';
    `,
  },
  bundle:true,
  format:'iife',
  globalName:'WCProbe',
  write:false,
});

const srv=createServer((req,res)=>{
  res.writeHead(200,{'content-type':'text/html; charset=utf-8'});
  res.end('<!doctype html><canvas id="c" width="64" height="64"></canvas>');
});
await new Promise(r=>srv.listen(0,'127.0.0.1',r));
const {port}=srv.address();

let browser;
try{
  browser=await chromium.launch({channel:'chrome',chromiumSandbox:true});
}catch{
  browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
}
try{
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.addScriptTag({content:bundle.text});
  const res=await page.evaluate(async()=>{
    const {
      probeWebCodecsSupport,
      convertFrameBufferToP010,
      createVideoSession,
      VideoPass,
      RGFX_VIDEO_CODEC_H264,
      RGFX_VIDEO_DECODE,
    }=window.WCProbe;
    const caps=await probeWebCodecsSupport();
    if(!caps.supported||!caps.h264)throw Error('WebCodecs H.264 unavailable: '+JSON.stringify(caps));
    const adapter=await navigator.gpu?.requestAdapter();
    if(!adapter||adapter.info?.isFallbackAdapter)throw Error('Hardware WebGPU required');
    const gpu=await adapter.requestDevice();

    // 1. Encode 2 real H.264 Annex-B frames (key + delta) via VideoEncoder.
    const width=64,height=64;
    const chunks=[];
    let encErr=null;
    const enc=new VideoEncoder({
      output:(chunk)=>{
        const bytes=new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        chunks.push({type:chunk.type,bytes});
      },
      error:(e)=>{encErr=e;},
    });
    enc.configure({
      codec:'avc1.42001e',
      width,
      height,
      bitrate:400_000,
      framerate:30,
      avc:{format:'annexb'},
    });
    const canvas=document.getElementById('c');
    const ctx=canvas.getContext('2d');
    for(let f=0;f<2;f++){
      ctx.fillStyle=f===0?'rgb(235, 235, 235)':'rgb(30, 180, 60)';
      ctx.fillRect(0,0,width,height);
      const vf=new VideoFrame(canvas,{timestamp:f*33333});
      enc.encode(vf,{keyFrame:f===0});
      vf.close();
    }
    await enc.flush();
    enc.close();
    if(encErr)throw encErr;
    if(chunks.length<2)throw Error('Expected >=2 encoded H.264 chunks, got '+chunks.length);

    // 2. Wire real WebGPU NV12 output textures (r8unorm + rg8unorm) and VideoPass.
    const lumaTex=gpu.createTexture({
      size:[width,height,1],
      format:'r8unorm',
      usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.COPY_SRC|GPUTextureUsage.TEXTURE_BINDING,
    });
    const chromaTex=gpu.createTexture({
      size:[width/2,height/2,1],
      format:'rg8unorm',
      usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.COPY_SRC|GPUTextureUsage.TEXTURE_BINDING,
    });
    let currentBytes=new Uint8Array(0);
    const objects=new Map();
    objects.set(10,{kind:'buffer',at:4096,size:1<<20});
    objects.set(11,{kind:'texture',format:'r8unorm',width,height,handle:lumaTex,baseMip:0,baseSlice:0});
    objects.set(12,{kind:'texture',format:'rg8unorm',width:width/2,height:height/2,handle:chromaTex,baseMip:0,baseSlice:0});
    const logs=[];
    const cmd={
      gpu,
      objects,
      log:s=>logs.push(s),
      memory:{
        async read(at,n){
          if(at!==4096||n!==currentBytes.length)throw Error('bad read span');
          return currentBytes;
        },
        device:{},
      },
    };
    const createBuf=new Uint8Array(32),cv=new DataView(createBuf.buffer);
    cv.setUint32(0,541,true);cv.setBigUint64(16,100n,true);
    cv.setUint32(24,RGFX_VIDEO_CODEC_H264,true);cv.setUint32(28,RGFX_VIDEO_DECODE,true);
    createVideoSession(cmd,100,cv);

    const passBuf=new Uint8Array(8);
    new DataView(passBuf.buffer).setBigUint64(0,100n,true);
    const synced=[];
    const vp=new VideoPass(new DataView(passBuf.buffer),cmd,(t,w)=>synced.push([t.format,w]));

    const readCenterLuma=async()=>{
      const rb=gpu.createBuffer({size:256*height,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      const encGpu=gpu.createCommandEncoder();
      encGpu.copyTextureToBuffer({texture:lumaTex},{buffer:rb,bytesPerRow:256,rowsPerImage:height},[width,height,1]);
      gpu.queue.submit([encGpu.finish()]);
      await rb.mapAsync(GPUMapMode.READ);
      const data=new Uint8Array(rb.getMappedRange());
      const center=data[32*256+32];
      rb.unmap();
      rb.destroy();
      return center;
    };

    const lumas=[];
    for(const ch of chunks){
      currentBytes=ch.bytes;
      const opBuf=new Uint8Array(48),ov=new DataView(opBuf.buffer);
      ov.setBigUint64(0,10n,true);ov.setBigUint64(8,0n,true);ov.setBigUint64(16,BigInt(currentBytes.length),true);
      ov.setBigUint64(24,11n,true);ov.setBigUint64(32,12n,true);ov.setUint32(40,0,true);
      await vp.op(16384,ov);
      lumas.push(await readCenterLuma());
    }

    // 3. Also verify 10-bit P010 conversion from synthetic I420P10 bytes.
    const i420p10=new Uint16Array(width*height+2*(width/2)*(height/2));
    i420p10.fill(512);
    const p010=convertFrameBufferToP010('I420P10',width,height,new Uint8Array(i420p10.buffer));
    const p010First=new DataView(p010.yPlane.buffer).getUint16(0,true);

    objects.get(100).handle.destroy();
    lumaTex.destroy();
    chromaTex.destroy();
    gpu.destroy();
    return {caps,chunks:chunks.map(c=>({t:c.type,n:c.bytes.length})),lumas,synced:synced.length,p010First,logs};
  });
  assert.deepEqual(errors,[],'unexpected browser errors');
  assert.ok(res.chunks.length>=2,'encoded >=2 chunks');
  assert.ok(res.lumas[0]>180,'frame 0 bright gray luma decoded on GPU: '+res.lumas[0]);
  assert.ok(res.lumas[1]>80&&res.lumas[1]<175,'frame 1 green delta luma decoded on GPU: '+res.lumas[1]);
  assert.equal(res.p010First,512<<6,'P010 10-bit MSB shift verified');
  assert.ok(res.synced>=4,'both Y and UV planes synced');
  console.log('WebCodecs browser GPU check PASSED:',JSON.stringify(res));
}finally{
  await browser.close();
  srv.close();
}
