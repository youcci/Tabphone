// Host-side kernel coverage test. The guest integration test separately
// verifies actual Metal dispatches and IOSurface readback.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import path from 'node:path';

const {outputFiles:[code]}=await build({stdin:{
  resolveDir:fileURLToPath(new URL('.',import.meta.url)),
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
  const results=await page.evaluate(async()=>{
    const {Compute,computePipeline,imageLibrary}=ImageTest;
    const adapter=await navigator.gpu.requestAdapter(),gpu=await adapter.requestDevice();
    const bytes=await imageLibrary(document.querySelector('#picker').files[0]);
    const wasm=Uint8Array.fromBase64(document.getElementById('metal-wasm').textContent);
    const {instance}=await WebAssembly.instantiate(wasm);
    const results={},objects=new Map(),notes=[];
    const cmd={compiler:instance.exports,gpu,objects,log:s=>notes.push(s)};
    objects.set(1,{kind:'library',size:bytes.length,next:bytes.length,bytes});
    const size=[64,32];
    const texture=(usage,format='rgba8unorm')=>({kind:'texture',width:size[0],height:size[1],mips:1,samples:1,format,glass:true,handle:gpu.createTexture({size,format,usage})});
    const src=texture(GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING);
    const dst=texture(GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST|GPUTextureUsage.STORAGE_BINDING);
    const bgra=texture(GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT|
      GPUTextureUsage.TEXTURE_BINDING,'bgra8unorm');
    const sampler={kind:'sampler',state:gpu.createSampler({minFilter:'linear',magFilter:'linear'}),normalized:false};
    const params=gpu.createBuffer({size:128,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC});
    const read=gpu.createBuffer({size:8192,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
    const pixels=new Uint32Array(2048).fill(0xff183c67);
    gpu.queue.writeTexture({texture:src.handle},pixels,{bytesPerRow:256},size);
    for(const filter of ['D2F6','D2F10','D4F6','D4F10','D8F10','D8F14','D8F18','D8F22','D8F26','D8F30','F3','F5','F7','F9','F11','F13','U2P3F3','U4P3F3','U8P3F3','U16P3F3','U32P3F3','U64P3F3','U128P3F3','U256P3F3']){
      for(const dir of ['H','V']){
        const name=filter+dir;
        const desc=new Uint8Array(112),v=new DataView(desc.buffer);
        v.setBigUint64(24,1n,true);v.setUint32(32,96,true);v.setUint32(36,name.length,true);
        desc.set(new TextEncoder().encode(name),96);
        objects.delete(2);
        computePipeline(cmd,2,desc,1);
        if(!objects.has(2)){results[name]=notes.at(-1);continue;}
        const data=new Float32Array(32);
        new Uint16Array(data.buffer).set(size);
        data[4]=data[9]=data[28]=1;
        data.fill(1/Number(filter.split('F')[1]),12,28);
        gpu.queue.writeBuffer(params,0,data);
        const outputTexture=name==='D2F6H'?bgra:dst;
        gpu.queue.writeTexture({texture:outputTexture.handle},pixels.fill(0x55555555),{bytesPerRow:256},size);
        gpu.pushErrorScope('validation');
        const encoder=gpu.createCommandEncoder(),scratch=[];
        const pass=new Compute(new DataView(new ArrayBuffer(0)),cmd,()=>params,encoder,scratch,()=>{},()=>{});
        pass.kernel=objects.get(2);
        pass.buffers[0]=[0,0];pass.textures=[outputTexture,src];pass.samplers=[sampler];
        pass.dispatch(63,31);
        if(outputTexture===bgra){
          const previous=scratch.intermediates.values().next().value;
          pass.dispatch(63,31);
          if(scratch.intermediates.size!==1||previous!==scratch.intermediates.values().next().value)
            throw Error('BGRA conversion allocated a second temporary image');
        }
        encoder.copyTextureToBuffer({texture:outputTexture.handle},{buffer:read,bytesPerRow:256},size);
        gpu.queue.submit([encoder.finish()]);
        const error=await gpu.popErrorScope();
        if(error)throw Error(name+' '+error.message);
        await read.mapAsync(GPUMapMode.READ);
        const output=new Uint32Array(read.getMappedRange());
        const expected=outputTexture===bgra?0xff673c18:0xff183c67;
        const wrong=output.findIndex((value,i)=>value!==(i%64===63||i>=31*64?0x55555555:expected));
        results[name]=wrong<0?'ok':wrong+' '+output[wrong].toString(16);
        read.unmap();
        for(const buffer of scratch)buffer.destroy();
      }
    }
    gpu.destroy();
    return results;
  });
  assert.deepEqual(errors,[]);
  console.log(results);
  assert.equal(Object.values(results).filter(v=>v==='ok').length,48);
}finally{await browser.close();}
