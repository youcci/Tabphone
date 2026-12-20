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
    // Verify extended two-plane formats (502 4:2:2, 503 4:4:4, 505 10-bit P010, 523 sRGB 4:4:4).
    const srgbToLin=v=>v<=0.04045?v/12.92:Math.pow((v+0.055)/1.055,2.4);
    const extCases=[
      {fmt:502,fourcc:0x34323266,full:true,matrix:2,w:13,h:7,subX:true,subY:false,deep:false,srgb:false,yOff:4,yPitch:16,uvOff:128,uvPitch:16,bufSize:260},
      {fmt:503,fourcc:0x34343476,full:false,matrix:2,w:11,h:5,subX:false,subY:false,deep:false,srgb:false,yOff:0,yPitch:16,uvOff:96,uvPitch:24,bufSize:240},
      {fmt:505,fourcc:0x78663230,full:true,matrix:3,w:10,h:6,subX:true,subY:true,deep:true,srgb:false,yOff:0,yPitch:24,uvOff:160,uvPitch:24,bufSize:240},
      {fmt:523,fourcc:0x34343466,full:true,matrix:2,w:9,h:5,subX:false,subY:false,deep:false,srgb:true,yOff:0,yPitch:12,uvOff:64,uvPitch:20,bufSize:180},
    ];
    let extChecks=0;
    for(const tc of extCases){
      const extBuf=new Uint8Array(tc.bufSize);
      for(let i=0;i<extBuf.length;i++)extBuf[i]=(i*53+i*i+97)%256;
      const bcmd=new Uint8Array(48),bd=new DataView(bcmd.buffer);
      bd.setUint32(0,516,true);bd.setUint32(16,10,true);bd.setUint32(32,tc.bufSize,true);
      await cmd.control(bcmd,10,0);
      const bHandle=cmd.objects.get(10).handle;
      gpu.queue.writeBuffer(bHandle,0,extBuf);
      const td=new Uint8Array(160),tv=new DataView(td.buffer);
      for(const [p,n] of Object.entries({0:521,16:11,32:10,40:tc.yOff,48:tc.yPitch,56:1,64:tc.fmt,68:2,72:tc.w,76:tc.h,
        80:1,84:1,88:1,92:1,120:tc.fourcc,124:2,128:tc.w,132:tc.h,136:tc.uvOff,144:tc.uvPitch,152:tc.matrix}))tv.setUint32(+p,n,true);
      await cmd.control(td,11,0);
      const t=cmd.objects.get(11),scratch=[];
      const output=gpu.createBuffer({size:tc.h*256,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
      const encoder=gpu.createCommandEncoder();
      syncYCbCr(cmd,t,false,()=>bHandle,encoder,scratch,()=>{});
      encoder.copyTextureToBuffer({texture:t.handle},{buffer:output,bytesPerRow:256},[tc.w,tc.h]);
      gpu.queue.submit([encoder.finish()]);
      const problem=await gpu.popErrorScope();
      check(!problem,problem?.message);
      gpu.pushErrorScope('validation');
      await output.mapAsync(GPUMapMode.READ);
      const samples=new Float16Array(output.getMappedRange());
      const u10at=a=>((extBuf[a+1]<<8)|extBuf[a])>>6;
      const chAt=(px,py,lane)=>tc.deep?u10at(tc.uvOff+py*tc.uvPitch+4*px+2*lane):extBuf[tc.uvOff+py*tc.uvPitch+2*px+lane];
      const wts=(tc.full?
        [[[-8,11483],[-2816,-5850],[14518,8]],[[-1,12900],[-1534,-3835],[15201,1]],[[0,12080],[-1348,-4680],[15412,-1]]]:
        [[[-9,13123],[-3218,-6686],[16591,9]],[[-1,14743],[-1753,-4383],[17373,1]],[[0,13806],[-1540,-5349],[17614,-1]]])[(tc.matrix||1)-1];
      for(let y=0;y<tc.h;y++)for(let x=0;x<tc.w;x++){
        const uv=lane=>{
          let c;
          if(tc.subX&&tc.subY){
            const px=x>>1,py=y>>1,qx=Math.min((tc.w-1)>>1,Math.max(0,px+(x&1?1:-1))),qy=Math.min((tc.h-1)>>1,Math.max(0,py+(y&1?1:-1)));
            c=(chAt(px,py,lane)*9+(chAt(px,qy,lane)+chAt(qx,py,lane))*3+chAt(qx,qy,lane)+8)>>4;
          }else if(tc.subX){
            const px=x>>1,qx=Math.min((tc.w-1)>>1,Math.max(0,px+(x&1?1:-1)));
            c=(chAt(px,y,lane)*3+chAt(qx,y,lane)+2)>>2;
          }else c=chAt(x,y,lane);
          return tc.deep?c-512:(c-128)*4;
        };
        const lv=tc.deep?u10at(tc.yOff+y*tc.yPitch+2*x):extBuf[tc.yOff+y*tc.yPitch+x];
        const l=tc.deep?(tc.full?256*Math.floor((32768*lv+511)/1023):9576*(lv-64)):
          (tc.full?256*Math.floor((32768*lv+127)/255):9576*(lv*4-64));
        const rgb=wts.map(([b,r])=>{
          const g=Math.min(2048,Math.max(0,(l+2048+b*uv(0)+r*uv(1))>>12))/2048;
          return tc.srgb?srgbToLin(g):g;
        });
        for(let i=0;i<4;i++){
          const actual=samples[y*128+x*4+i],expected=i<3?rgb[i]:1;
          const tol=tc.srgb?0.002:0;
          check(Math.abs(actual-expected)<=tol,JSON.stringify({fmt:tc.fmt,x,y,i,actual,expected}));
          extChecks++;
        }
      }
      output.unmap();output.destroy();for(const b of scratch)b.destroy();
      cmd.remove(11);cmd.remove(10);
    }
    next.destroy();cmd.close();
    const error=await gpu.popErrorScope();
    check(!error&&!errors.length&&!cmd.allocated,error?.message??errors.join(','));
    return {pixels,checks,extChecks,ranges:2,matrices:4,framesPerTexture:2};
  });
  assert.deepEqual(errors,[]);
  assert.equal(results.checks,5824);
  assert.ok(results.extChecks>800);
  console.log(JSON.stringify({browser:browser.version(),...results},null,2));
}finally{await browser.close();}
