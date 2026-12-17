import fs from 'node:fs';
const kernels=fs.readFileSync('validate/core-image.txt','utf8').trim().split('\n===\n');
// Host-side kernel coverage test. The guest integration test separately
// verifies actual Metal dispatches and IOSurface readback.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import path from 'node:path';

const {outputFiles:[code]}=await build({stdin:{
  resolveDir:fileURLToPath(new URL('../app/',import.meta.url)),
  contents:"export {Compute,computePipeline} from './metal-compute.mjs';export {imageLibrary} from './quartz-library.mjs';"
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
  const results=await page.evaluate(async kernels=>{
    const {Compute,computePipeline,imageLibrary}=ImageTest;
    const adapter=await navigator.gpu.requestAdapter(),gpu=await adapter.requestDevice();
    const results={},cmd={gpu};
    const size=[64,32],format='rgba8unorm';
    const texture=usage=>({kind:'texture',mips:1,samples:1,format,glass:true,handle:gpu.createTexture({size,format,usage})});
    const src=texture(GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING);
    const dst=texture(GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST|GPUTextureUsage.STORAGE_BINDING);
    const sampler={kind:'sampler',state:gpu.createSampler({minFilter:'linear',magFilter:'linear'}),normalized:true};
    const params=gpu.createBuffer({size:208,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC});
    const read=gpu.createBuffer({size:8192,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
    const inputs=[0x40802010,0x80604020,0xff804020];
    const decode=x=>Math.round(128*Math.pow((x/128+0.055)/1.055,2.4));
    const encode=x=>Math.round(255*(1.055*Math.pow(x/255,1/2.4)-0.055));
    const expected=[(128<<24)|(decode(32)<<16)|(decode(16)<<8)|decode(64),inputs[1],(255<<24)|(encode(128)<<16)|(encode(64)<<8)|encode(32)];
    for(let i=0;i<3;i++){
      const bytes=[128,196,164][i];
      const data=new Float32Array(52);
      data[4]=data[9]=data[16]=data[17]=1;data[18]=62;data[19]=30;
      const base=[6,7,5][i];
      data[4*base]=1/64;data[4*base+5]=1/32;
      if(i===0)data.set([0,0,64,32],20);
      else data.set([1,1,+(i===1),+(i===2)],(base+4)*4);
      gpu.queue.writeBuffer(params,0,data);
      const pixels=new Uint32Array(2048).fill(inputs[i]);
      gpu.queue.writeTexture({texture:src.handle},pixels,{bytesPerRow:256},size);
      gpu.queue.writeTexture({texture:dst.handle},pixels.fill(0x55555555),{bytesPerRow:256},size);
      gpu.pushErrorScope('validation');
      const encoder=gpu.createCommandEncoder(),scratch=[];
      const pass=new Compute(new DataView(new ArrayBuffer(0)),cmd,()=>params,encoder,scratch,()=>{},()=>{});
      pass.kernel={uniformBytes:bytes,code:kernels[i],formats:new Map()};
      pass.buffers[0]=[0,0];pass.textures=[dst,src];pass.samplers=[sampler];
      pass.dispatch(63,31);
      encoder.copyTextureToBuffer({texture:dst.handle},{buffer:read,bytesPerRow:256},size);
      gpu.queue.submit([encoder.finish()]);
      const error=await gpu.popErrorScope();if(error)throw Error(error.message);
      await read.mapAsync(GPUMapMode.READ);
      const words=new Uint32Array(read.getMappedRange());
      const want=expected[i]>>>0;
      const mismatch=words.findIndex((v,j)=>v!==(j%64>=62||j>=30*64?0x55555555:want));
      results[i+145]=[mismatch,want.toString(16),words[0].toString(16)];
      read.unmap();for(const b of scratch)b.destroy();
    }
    gpu.destroy();return results;
  },kernels);
  assert.deepEqual(errors,[]);
  console.log(results);
  assert.ok(Object.values(results).every(([i])=>i===-1));
}finally{await browser.close();}
