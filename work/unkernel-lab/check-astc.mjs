// SPDX-License-Identifier: AGPL-3.0-only
// Real WebGPU blits on a device created without optional compression.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {paths} from './server.mjs';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const wasm=readFileSync(paths.astc).toString('base64');
const {outputFiles:[code]}=await build({stdin:{resolveDir:process.cwd(),
  contents:"export {astcDecoder} from './astc.mjs';export {gpuAstcDecoder} from './astc-gpu.mjs';export {MetalCommands} from '../app/metal-commands.mjs';export {texture} from '../app/metal-pipeline.mjs';"},
  bundle:true,format:'iife',globalName:'Probe',write:false});
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://localhost/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Test</title>'}));
  await page.goto('http://localhost/');
  await page.addScriptTag({content:code.text});
  const result=await page.evaluate(async base64=>{
    const gpu=await (await navigator.gpu.requestAdapter()).requestDevice();
    const runMode=async useGpu=>{
      const device={astcDecoder:Probe.astcDecoder(Uint8Array.fromBase64(base64)),
        ...(useGpu?{gpuAstcDecoder:Probe.gpuAstcDecoder(gpu)}:{})};
      const log=[],reads=[],results=[];
      let blocks;
      const cmd=new Probe.MetalCommands(gpu,{device,read(at,n){
        reads.push([at,n]);return new Uint8Array(blocks.buffer,at-16,n);
      }},m=>log.push(m));
      const op=(tag,...args)=>{
        const bytes=new Uint8Array(8+args.length*8),view=new DataView(bytes.buffer);
        view.setUint16(0,tag,true);view.setUint32(4,bytes.length,true);
        new BigUint64Array(bytes.buffer,8).set(args.map(BigInt));return bytes;
      };
      for(const format of [204,186,212,194]){
        const edge=format===204||format===186?4:8;
        const pitch=Math.ceil(1170/edge)*16,bytes=pitch*Math.ceil(2532/edge);
        blocks=new Uint32Array(bytes/4);
        for(let i=0;i<blocks.length;i+=4)blocks.set([0xfffffdfc,0xffffffff,0xffff,0xffff0000],i);
        blocks.set([0,0xffffffff],blocks.length-2);
        cmd.objects.set(1,{kind:'buffer',size:bytes,at:16});
        const desc=new DataView(new ArrayBuffer(104));
        [format,2,1170,2532,1,1,1,1,1,0,0x05040302,0].forEach((n,i)=>desc.setUint32(56+i*4,n,true));
        Probe.texture(cmd,2,desc,519);
        const t=cmd.objects.get(2);
        const transfer=op(12289,1,2,0,pitch,bytes,1170,2532,1,0,0,0,0,0);
        await cmd.execute(Uint8Array.from([...op(3),...transfer,...op(4)]));
        const encoder=gpu.createCommandEncoder();
        const out=gpu.createBuffer({size:512,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
        for(const [x,y,offset] of [[0,0,0],[1169,2531,256]]){
          encoder.copyTextureToBuffer({texture:t.handle,origin:[x,y,0]},{buffer:out,offset},[1,1,1]);
        }
        gpu.queue.submit([encoder.finish()]);
        await out.mapAsync(GPUMapMode.READ);
        const words=new Uint32Array(out.getMappedRange());
        results.push([t.format,words[0],words[64],cmd.allocated]);
        out.unmap();out.destroy();cmd.remove(2);
      }
      return {results,reads,allocated:cmd.allocated,log};
    };
    const wasmRun=await runMode(false);
    const gpuRun=await runMode(true);
    gpu.destroy();
    return {astc:gpu.features.has('texture-compression-astc'),wasmRun,gpuRun};
  },wasm);
  assert.deepEqual(errors,[]);
  assert.equal(result.astc,false);
  const expected=['rgba8unorm','rgba8unorm-srgb','rgba8unorm','rgba8unorm-srgb'].map(format=>[format,0xff0000ff,0xffff0000,1170*2532*4]);
  const expectedReads=[[16,2967504],[16,2967504],[16,147*317*16],[16,147*317*16]];
  for(const run of [result.wasmRun,result.gpuRun]){
    assert.deepEqual(run.results,expected);
    assert.deepEqual(run.reads,expectedReads);
    assert.equal(run.allocated,0);
  }
  assert.ok(result.gpuRun.log.some(s=>s.includes('WebGPU compute decoded ASTC')));
  console.log('1170x2532 linear and sRGB ASTC 4x4 and 8x8 uploads, edge texels and allocation accounting passed on both WASM and WebGPU compute');
}finally{await browser.close();}
