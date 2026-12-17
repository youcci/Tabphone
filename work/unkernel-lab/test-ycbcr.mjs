// SPDX-License-Identifier: AGPL-3.0-only
// Test the same command decoder and texture sync functions as the lab.
// No guest files are needed.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {adapter} from './adapter.mjs';

process.env.LAB_YCBCR='1';
const {outputFiles:[code]}=await build({stdin:{resolveDir:fileURLToPath(new URL('.',import.meta.url)),
  contents:"export {MetalCommands} from '../app/metal-commands.mjs';export {syncYCbCr} from './ycbcr.mjs';"},
  plugins:[adapter],bundle:true,format:'iife',globalName:'Probe',write:false});
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html>'}));
  await page.goto('http://127.0.0.1/');
  await page.addScriptTag({content:code.text});
  const results=await page.evaluate(async()=>{
    const adapter=await navigator.gpu.requestAdapter(),gpu=await adapter.requestDevice();
    const {MetalCommands,syncYCbCr}=Probe;
    const errors=[];
    gpu.addEventListener('uncapturederror',e=>errors.push(e.error.message));
    const check=(ok,error)=>{if(!ok)throw Error(error);};
    gpu.pushErrorScope('validation');
    const cmd=new MetalCommands(gpu,{id:0},()=>{});
    const first=new Uint8Array(264),second=new Uint8Array(264);
    for(let i=0;i<264;i++){
      first[i]=(i*43+i*i+133)%256;
      second[i]=(i*19+181)%256;
    }
    const bytes=new Uint8Array(160),d=new DataView(bytes.buffer);
    const set=(offset,n)=>d.setUint32(offset,n,true);
    set(0,516);set(16,1);set(32,262);
    await cmd.control(bytes.slice(0,48),1,0);
    const src=cmd.objects.get(1).handle;
    const next=gpu.createBuffer({size:264,usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});
    gpu.queue.writeBuffer(next,0,second);
    for(const [p,n] of Object.entries({0:521,16:2,32:1,40:3,48:17,56:1,64:500,68:2,72:13,76:7,
      80:1,84:1,88:1,92:1,124:2,128:13,132:7,136:191,144:19}))set(+p,n);
    // Independent scalar reference at chroma texel coordinates. Values
    // are in 1/2048 units so all expected results fit exactly in half.
    const reference=(data,x,y,full,matrix)=>{
      const weights=full?
        [[[-8,11483],[-2816,-5850],[14518,8]],[[-1,12900],[-1534,-3835],[15201,1]],[[0,12080],[-1348,-4680],[15412,-1]]]:
        [[[-9,13123],[-3218,-6686],[16591,9]],[[-1,14743],[-1753,-4383],[17373,1]],[[0,13806],[-1540,-5349],[17614,-1]]];
      const uv=lane=>{
        const u=(x-.5)/2,v=(y-.5)/2;
        let value=0;
        for(let i=Math.floor(u);i<=Math.ceil(u);i++)for(let j=Math.floor(v);j<=Math.ceil(v);j++){
          const index=191+19*Math.min(3,Math.max(0,j))+2*Math.min(6,Math.max(0,i))+lane;
          value+=data[index]*(1-Math.abs(i-u))*(1-Math.abs(j-v));
        }
        return (Math.round(value)-128)*4;
      };
      const c=data[3+y*17+x],l=full?256*Math.round(c*32768/255):38304*(c-16);
      const rgb=weights[(matrix||1)-1].map(([b,r])=>Math.min(2048,Math.max(0,Math.round((l+b*uv(0)+r*uv(1))/4096))));
      return [...rgb,2048];
    };
    let pixels=0,checks=0;
    for(const full of [false,true])for(const matrix of [0,1,2,3]){
      set(120,full?0x34323066:0x34323076);set(152,matrix);
      await cmd.control(bytes,2,0);
      const t=cmd.objects.get(2),scratch=[],reads=[];
      check(cmd.allocated===262+13*7*8&&t.glass,'Wrong allocation');
      const get=(id,start,len,write,texels)=>{
        check(id===1&&!write&&texels,'Unexpected read');
        reads.push([start,len]);return src;
      };
      const output=gpu.createBuffer({size:14*256,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
      const encoder=gpu.createCommandEncoder();
      gpu.queue.writeBuffer(src,0,first);
      let reserved=0;
      for(let index=0;index<2;index++){
        if(index)encoder.copyBufferToBuffer(next,0,src,0,264);
        syncYCbCr(cmd,t,false,get,encoder,scratch,n=>reserved+=n);
        encoder.copyTextureToBuffer({texture:t.handle},{buffer:output,offset:index*7*256,bytesPerRow:256},[13,7]);
      }
      check(reserved===196+2*48&&scratch.length===3,'Unexpected scratch allocation');
      check(JSON.stringify(reads)==='[[3,115],[191,71],[3,115],[191,71]]','Bad plane ranges');
      gpu.queue.submit([encoder.finish()]);
      const problem=await gpu.popErrorScope();
      check(!problem,problem?.message);
      gpu.pushErrorScope('validation');
      await output.mapAsync(GPUMapMode.READ);
      const samples=new Float16Array(output.getMappedRange());
      for(let k=0;k<2;k++)for(let y=0;y<7;y++)for(let x=0;x<13;x++){
        const rgba=reference(k?second:first,x,y,full,matrix);
        for(let i=0;i<4;i++){
          const actual=2048*samples[(k*7+y)*128+x*4+i];
          check(actual===rgba[i],JSON.stringify({x,y,k,i,full,matrix,actual,expected:rgba[i]}));
          checks++;
        }
        pixels++;
      }
      output.unmap();output.destroy();for(const b of scratch)b.destroy();
      cmd.remove(2);
      check(cmd.allocated===262,'Leaked texture');
    }
    next.destroy();cmd.close();
    const error=await gpu.popErrorScope();
    check(!error&&!errors.length&&!cmd.allocated,error?.message??errors.join(','));
    return {pixels,checks,ranges:2,matrices:4,framesPerTexture:2};
  });
  assert.deepEqual(errors,[]);
  assert.equal(results.checks,5824);
  console.log(JSON.stringify({browser:browser.version(),...results},null,2));
}finally{await browser.close();}
