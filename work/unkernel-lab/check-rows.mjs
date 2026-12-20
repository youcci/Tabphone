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
    for(const xr of [false,true])for(const storage of [false,true])for(const pitch of [1024,1064,1280]){
      const w=256,h=12,row=w*4,span=pitch*(h-1)+row,bpp=xr?8:4;
      const at=65536,initial=new Uint8Array(span);
      for(let i=0;i<span;i++)initial[i]=(i*33+47)%256;
      const usageBits=GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST|(storage?GPUBufferUsage.STORAGE:0);
      async function trial(fast,mode){
        const device=fast?{collectPadding:Probe.collectPadding}:{};
        let full=0,gaps=0,dst,aliasDst;
        const mem={device,id:1,validate(p,n){check((p===at||p===at+65536)&&n===span,'grant');},
          read(p,n){
            this.validate(p,n);full++;return initial;
          },
          write(p,data){
            this.validate(p,data.length);
            if(p===at)dst=data.slice();
            else aliasDst=data.slice();
          },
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
          handle:gpu.createBuffer({size:span,usage:usageBits})});
        cmd.objects.set(4,{kind:'buffer',size:span,at:at+65536,
          handle:gpu.createBuffer({size:span,usage:usageBits})});
        cmd.objects.set(3,{kind:'texture',width:w,height:h,samples:1,depth:1,mips:1,bpp,xr,format:xr?'rgba16float':'rgba8unorm',slices:1,
          linear:{id:2,surface:99,offset:0,pitch,stride:0,alpha:0,end:span},handle:gpu.createTexture({
            size:[w,h],format:xr?'rgba16float':'rgba8unorm',
            usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.COPY_SRC|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT})});
        const render=(load,store=1,val=77)=>{
          const pass=op(1,...Array(30).fill(0));
          const descriptor=new DataView(pass.buffer,8);
          descriptor.setUint32(0,1,true);
          descriptor.setBigUint64(152,3n,true);
          descriptor.setUint32(200,load,true);descriptor.setUint32(204,store,true);
          for(let j=0;j<4;j++)descriptor.setFloat64(168+8*j,val/255,true);
          return [...pass,...op(4)];
        };
        const blitCopy=()=>[...op(3),...op(12288,2,4,0,0,span),...op(4)];
        let stream;
        if(mode==='single')stream=[...render(2)];
        else if(mode==='again')stream=[...render(2,1,19),...render(2,1,77)];
        else if(mode==='read')stream=[...render(2,1,77),...render(1,1,0)];
        else if(mode==='load-first')stream=[...render(1,1,0)];
        else if(mode==='discard')stream=[...render(2,1,77),...render(1,0,0),...render(1,1,0)];
        else if(mode==='alias')stream=[...render(2,1,77),...blitCopy()];
        await cmd.execute(Uint8Array.from(stream));
        for(let i=0;i<dst.length;i++){
          if(i%pitch>=row)check(dst[i]===initial[i],'padding changed');
          else if(!xr&&mode!=='load-first')check(dst[i]===77,'wrong pixel in '+mode);
          else if(!xr&&mode==='load-first')check(dst[i]===initial[i],'load-first pixel changed');
        }
        if(mode==='alias'){
          check(aliasDst&&aliasDst.every((b,i)=>dst[i]===b),'alias copy missed deferred flush');
        }
        cmd.close();return {full,gaps,dst};
      }
      for(const use of ['single','again','read','load-first','discard','alias']){
        const original=await trial(false,use),fast=await trial(true,use);
        check(original.dst.every((b,i)=>fast.dst[i]===b),'readback mismatch in '+use);
        const isolated=use==='single'||use==='again'||use==='read';
        check(fast.gaps===Number(isolated&&pitch>row),'unexpected gap request in '+use);
        if(isolated)check(fast.full===0,'redundant full request in '+use);
        if(use==='load-first'||use==='alias')check(fast.full===1,'missing explicit read in '+use);
        tests++;
      }
    }
    // Verify 2-plane RGB10A8_2P_XR10 direct-storage vs fallback with non-zero offset.
    {
      const w=128,h=8,offset=256,pitch=576,alpha=offset+pitch*h+128,stride=160;
      const end=alpha+(h-1)*stride+w,totalSize=end+64;
      const initial=new Uint8Array(totalSize);
      for(let i=0;i<totalSize;i++)initial[i]=(i*29+13)&255;
      async function xr2p(storage){
        let out;
        const mem={device:{},id:1,validate(){},read(p,n){return initial.subarray(p-65536,p-65536+n);},
          write(p,d){out=initial.slice();out.set(d,p-65536);}};
        const cmd=new Probe.MetalCommands(gpu,mem,()=>{});
        cmd.objects.set(2,{kind:'buffer',size:totalSize,at:65536,handle:gpu.createBuffer({size:totalSize,
          usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST|(storage?GPUBufferUsage.STORAGE:0)})});
        cmd.objects.set(3,{kind:'texture',width:w,height:h,samples:1,depth:1,mips:1,bpp:8,xr:true,format:'rgba16float',slices:1,
          linear:{id:2,surface:55,offset,pitch,stride,alpha,end},handle:gpu.createTexture({size:[w,h],format:'rgba16float',
            usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.COPY_SRC|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT})});
        const pass=op(1,...Array(30).fill(0)),d=new DataView(pass.buffer,8);
        d.setUint32(0,1,true);d.setBigUint64(152,3n,true);d.setUint32(200,2,true);d.setUint32(204,1,true);
        d.setFloat64(168,0.25,true);d.setFloat64(176,0.5,true);d.setFloat64(184,0.75,true);d.setFloat64(192,0.5,true);
        await cmd.execute(Uint8Array.from([...pass,...op(4)]));
        cmd.close();return out;
      }
      const ref=await xr2p(false),dir=await xr2p(true);
      check(ref.every((b,i)=>dir[i]===b),'2-plane XR10 direct storage mismatch');
      for(let i=0;i<offset;i++)check(dir[i]===initial[i],'before offset changed');
      for(let i=offset+pitch*h;i<alpha;i++)check(dir[i]===initial[i],'plane gap changed');
      for(let i=end;i<totalSize;i++)check(dir[i]===initial[i],'after end changed');
      tests++;
    }
    gpu.destroy();return tests;
  });
  assert.equal(result,73);assert.deepEqual(errors,[]);
  console.log(result,'WebGPU comparisons passed (residency, deferred writeback, discard, aliasing, XR10 direct)');
}finally{await browser.close();}
