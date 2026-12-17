// SPDX-License-Identifier: AGPL-3.0-only
// Compare whole uploads with the optional padding-only reads on WebGPU.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const {outputFiles:[code]}=await build({stdin:{resolveDir:fileURLToPath(new URL('.',import.meta.url)),
  contents:"export {collectPadding} from './rows.mjs';export {MetalCommands} from '../app/metal-commands.mjs';"},
  bundle:true,format:'iife',globalName:'Probe',write:false});
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://localhost/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Rows</title>'}));
  await page.goto('http://localhost/');
  await page.addScriptTag({content:code.text});
  const result=await page.evaluate(async()=>{
    const gpu=await (await navigator.gpu.requestAdapter()).requestDevice();
    const op=(tag,...args)=>{
      const bytes=new Uint8Array(8+args.length*8),view=new DataView(bytes.buffer);
      view.setUint16(0,tag,true);view.setUint32(4,bytes.length,true);
      new BigUint64Array(bytes.buffer,8).set(args.map(BigInt));return bytes;
    };
    const check=(v,msg)=>{if(!v)throw Error(msg);};
    let tests=0;
    for(const xr of [false,true])for(const pitch of [1024,1064,1280]){
      const w=256,h=12,row=w*4,span=pitch*(h-1)+row,bpp=xr?8:4;
      const at=65536,initial=new Uint8Array(span);
      for(let i=0;i<span;i++)initial[i]=(i*33+47)%256;
      async function trial(fast,usage){
        const device=fast?{collectPadding:Probe.collectPadding}:{};
        let full=0,gaps=0,dst;
        const mem={device,id:1,validate(p,n){check(p===at&&n===span,'grant');},
          read(p,n){
            this.validate(p,n);full++;return initial;
          },
          write(p,data){this.validate(p,data.length);dst=data.slice();},
          link:{post(code,data,id,n){
            const [p,gap,step,count]=new Uint32Array(data.buffer);
            check(code===10&&id===1&&p===at+row&&step===pitch&&gap===pitch-row&&count===h-1&&n===gap*count,'fields');
            const out=new Uint8Array(n);
            for(let i=0;i<count;i++)out.set(initial.subarray(i*step+row,(i+1)*step),i*gap);
            gaps++;
            return out;
          }}};
        const cmd=new Probe.MetalCommands(gpu,mem,()=>{});
        cmd.objects.set(2,{kind:'buffer',size:span,at,
          handle:gpu.createBuffer({size:span,usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST})});
        cmd.objects.set(3,{kind:'texture',width:w,height:h,samples:1,depth:1,mips:1,bpp,xr,format:xr?'rgba16float':'rgba8unorm',slices:1,
          linear:{id:2,surface:99,offset:0,pitch,stride:0,alpha:0,end:span},handle:gpu.createTexture({
            size:[w,h],format:xr?'rgba16float':'rgba8unorm',
            usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.COPY_SRC|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT})});
        const render=load=>{
          const pass=op(1,...Array(30).fill(0));
          const descriptor=new DataView(pass.buffer,8);
          descriptor.setUint32(0,1,true);
          descriptor.setBigUint64(152,3n,true);
          descriptor.setUint32(200,load,true);descriptor.setUint32(204,1,true);
          for(let j=0;j<4;j++)descriptor.setFloat64(168+8*j,77/255,true);
          return [...pass,...op(4)];
        };
        await cmd.execute(Uint8Array.from([...render(2),...(usage==='single'?[]:render(usage==='again'?2:1))]));
        for(let i=0;i<dst.length;i++){
          if(i%pitch>=row)check(dst[i]===initial[i],'padding changed');
          else if(!xr)check(dst[i]===77,'wrong pixel');
        }
        cmd.close();return {full,gaps,dst};
      }
      for(const use of ['single','again','read']){
        const original=await trial(false,use),fast=await trial(true,use);
        check(original.dst.every((b,i)=>fast.dst[i]===b),'readback mismatch');
        check(fast.gaps===Number(use==='single'&&pitch>row),'unexpected gap request');
        if(use==='single')check(fast.full===0,'redundant full request');
        if(use==='read')check(fast.full===1,'missing explicit read');
        tests++;
      }
    }
    gpu.destroy();return tests;
  });
  assert.equal(result,18);assert.deepEqual(errors,[]);
  console.log(result,'WebGPU comparisons passed with single or repeated clears and read-after-write');
}finally{await browser.close();}
