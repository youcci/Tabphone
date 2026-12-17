// Host-side SiriUICore draw test. The guest integration test separately
// verifies actual Metal dispatches and IOSurface readback.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import path from 'node:path';

const {outputFiles:[code]}=await build({stdin:{
  resolveDir:fileURLToPath(new URL('.',import.meta.url)),
  contents:"export {pipeline} from './metal-pipeline.mjs';export {Render} from './metal-render.mjs';export {siriLibrary} from './quartz-library.mjs';"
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
    const {pipeline,Render,siriLibrary}=ImageTest;
    const adapter=await navigator.gpu.requestAdapter(),gpu=await adapter.requestDevice();
    const bytes=await siriLibrary(document.querySelector('#picker').files[0]);
    const wasm=Uint8Array.fromBase64(document.getElementById('metal-wasm').textContent);
    const {instance}=await WebAssembly.instantiate(wasm);
    const results={},objects=new Map(),notes=[];
    const cmd={compiler:instance.exports,gpu,objects,log:s=>notes.push(s)};
    objects.set(1,{kind:'library',size:bytes.length,next:bytes.length,bytes});
    const pairs=[['quadGen','blitNearest'],['shadowGenVert','shadowFrag'],['sphereVert','sphereFrag'],
      ['compSphereVert','compositeSphere'],['siriChipVert','siriChipFrag']];
    const size=[32,32];
    function tex(format='rgba8unorm',samples=1,volume=false){
      const usage=GPUTextureUsage.TEXTURE_BINDING|(volume?0:GPUTextureUsage.RENDER_ATTACHMENT)|
        (samples===1?GPUTextureUsage.COPY_DST:0);
      const handle=gpu.createTexture({format,usage,size:volume?[32,32,32]:size,sampleCount:samples,dimension:volume?'3d':'2d'});
      return {kind:'texture',mips:1,slices:1,width:32,height:32,bpp:4,glass:true,handle,format,samples,volume};
    }
    const input=tex(),volume=tex('r8unorm',1,true);
    const uniforms=gpu.createBuffer({size:4096,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC});
    objects.set(3,{kind:'buffer',handle:uniforms,size:4096});
    const data=new Float32Array(1024).fill(1);
    gpu.queue.writeBuffer(uniforms,0,data);
    gpu.queue.writeTexture({texture:input.handle},new Uint32Array(1024).fill(0xff204080),{bytesPerRow:128},size);
    for(const [vs,fs] of pairs){
      const desc=new Uint8Array(560),v=new DataView(desc.buffer);
      const set=(p,n)=>v.setUint32(p,n,true);
      const mask=fs==='sphereFrag',samples=mask?1:4;
      for(const [p,n] of [[24,1],[32,1],[40,496],[44,vs.length],[48,528],[52,fs.length],
        [96,samples],[100,1],[112,4],[128,mask?10:80],[160,15]])set(p,n);
      desc.set(new TextEncoder().encode(vs),496);
      desc.set(new TextEncoder().encode(fs),528);
      objects.delete(2);
      await pipeline(cmd,2,desc,1);
      const pipe=objects.get(2);
      if(!pipe){results[vs]=notes.at(-1);continue;}
      gpu.pushErrorScope('validation');
      objects.set(4,tex(pipe.format,samples));
      const resolve=gpu.createTexture({format:pipe.format,size,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
      objects.set(5,{...objects.get(4),samples:1,handle:resolve});
      const pass=new DataView(new ArrayBuffer(240));
      for(const [p,n] of [[0,1],[152,4],[160,mask?0:5],[200,2],[204,mask?1:2]])pass.setUint32(p,n,true);
      const encoder=gpu.createCommandEncoder(),scratch=[];
      const render=new Render(pass,cmd,()=>uniforms,encoder,scratch,()=>{},()=>{});
      for(let i=0;i<4;i++){render.vertex.set(i,[3,0]);render.fragment.set(i,[3,0]);}
      render.vertexTextures.set(0,volume);
      render.textures.set(0,input);render.textures.set(1,input);
      render.pipeline=pipe;
      render.draw(0,3,1,0);render.end();
      const read=gpu.createBuffer({size:256,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      if(vs==='quadGen')encoder.copyTextureToBuffer({texture:resolve},{buffer:read},[1,1]);
      gpu.queue.submit([encoder.finish()]);
      const error=await gpu.popErrorScope();
      results[vs]=error?error.message.slice(0,220):'ok';
      if(!error&&vs==='quadGen'){
        await read.mapAsync(GPUMapMode.READ);
        const pixel=new Uint32Array(read.getMappedRange())[0];
        read.unmap();
        // blitNearest writes RGB times fadeAlpha and explicitly sets alpha to zero.
        if(pixel!==0x00804020)results[vs]='wrong color '+pixel.toString(16);
      }
      await gpu.queue.onSubmittedWorkDone();
      for(const b of scratch)b.destroy();
      read.destroy();resolve.destroy();objects.get(4).handle.destroy();
    }
    gpu.destroy();
    return results;
  });
  assert.deepEqual(errors,[]);
  console.log(results);
  assert.equal(Object.values(results).filter(v=>v==='ok').length,5);
}finally{await browser.close();}
