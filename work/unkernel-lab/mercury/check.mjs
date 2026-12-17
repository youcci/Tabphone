// SPDX-License-Identifier: AGPL-3.0-only
// Test-only. Read the OS library through the existing immutable file reader.
// No library, WGSL or image data is included in the exported website.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {readFileSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {installMercury} from './adapter.mjs';
process.chdir(fileURLToPath(new URL('..',import.meta.url)));
const disk=resolve(process.argv[2]||'../inputs/data.img');
const stamp=()=>[statSync(disk).mtimeMs,statSync(disk).size];
const before=stamp();
const {outputFiles:[code]}=await build({stdin:{resolveDir:process.cwd(),
  contents:"export {pipeline,texture,heapTextureSize} from '../app/metal-pipeline.mjs';export {Render} from '../app/metal-render.mjs';export {library} from '../app/quartz-library.mjs';"},
  bundle:true,format:'iife',globalName:'Probe',write:false,plugins:[{name:'mercury',setup(build){
    installMercury(build);
    build.onLoad({filter:/quartz-library\.mjs$/},({path})=>({contents:readFileSync(path,'utf8')+'\nexport {library};',loader:'js'}));
  }}]});
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',req=>{if(/^https?:/.test(req.url()))errors.push('unexpected request');});
  await page.goto(new URL('./check.mjs',import.meta.url).href);
  await page.setContent('<input type=file>');
  await page.addScriptTag({content:code.text});
  await page.setInputFiles('input',disk);
  const result=await page.evaluate(async encoded=>{
    const {pipeline,texture,heapTextureSize,Render,library}=Probe;
    const adapter=await navigator.gpu.requestAdapter();
    if(!adapter||adapter.info?.isFallbackAdapter)throw Error('Hardware WebGPU required');
    const gpu=await adapter.requestDevice();
    const bytes=await library(document.querySelector('input').files[0],
      ['root','System','Library','ExtensionKit','Extensions','MercuryPosterExtension.appex','default.metallib']);
    const {instance}=await WebAssembly.instantiate(Uint8Array.fromBase64(encoded));
    const notes=[],objects=new Map(),cmd={gpu,compiler:instance.exports,objects,log:s=>notes.push(s)};
    objects.set(1,{kind:'library',size:bytes.length,next:bytes.length,bytes});
    const vs='celosia::vertexShader',fs='celosia::fragmentShader';
    const rows=[];
    // Test the allocation check independently of draw and resolve. A
    // logical two-sample footprint must never authorize four samples.
    const rejectTexture=(format,type,n,capacity,reason)=>{
      const request=new DataView(new ArrayBuffer(104));
      [format,type,32,32,1,1,1,n].forEach((a,i)=>request.setUint32(56+i*4,a,true));
      cmd.capacity=capacity;cmd.allocated=0;
      try{texture(cmd,77,request,519);}
      catch(error){
        if(!objects.has(77)&&!cmd.allocated&&error.message.includes(reason))return;
        throw error;
      }
      throw Error('accepted an invalid texture');
    };
    rejectTexture(81,4,2,16383,'texture memory limit');
    rejectTexture(250,4,2,8191,'texture memory limit');
    rejectTexture(81,2,2,65536,'texture type');
    rejectTexture(81,4,3,65536,'texture type');
    rejectTexture(80,4,2,65536,'texture type');
    for(const samples of [1,2,4])for(const flags of [0,1,2,3]){
      const fmt=samples===1?80:81;
      const desc=new Uint8Array(640),v=new DataView(desc.buffer);
      for(const [p,n] of [[24,1],[32,1],[40,496],[44,vs.length],[48,528],[52,fs.length],[72,560],[76,2],
        [96,samples],[100,1],[104,samples===1?0:250],[112,4],[128,fmt],[160,15],[560,1],[564,53],[568,flags>>1],[600,0],[604,53],[608,flags&1]])
        v.setUint32(p,n,true);
      desc.set(new TextEncoder().encode(vs),496);
      desc.set(new TextEncoder().encode(fs),528);
      objects.delete(2);
      await pipeline(cmd,2,desc,1);
      const pipe=objects.get(2);
      if(!pipe)throw Error(notes.at(-1));
      if(pipe.mercury.secondary!==!!(flags&1)||pipe.mercury.tablet!==!!(flags&2))throw Error('wrong specialization');
      const pixels=[];
      for(let trial=0;trial<(samples>1?7:6);trial++){
        gpu.pushErrorScope('validation');
        const size=[32,32],scratch=[];
        cmd.allocated=0;cmd.capacity=65536;
        function tex(id,format=80,n=1){
          const v=new DataView(new ArrayBuffer(104));
          [format,n===1?2:4,32,32,1,1,1,n].forEach((a,i)=>v.setUint32(56+i*4,a,true));
          const event=heapTextureSize(cmd,new DataView(v.buffer,32),1);
          const bpp=format===250?2:4;
          if(Number(new DataView(event.buffer,event.byteOffset).getBigUint64(24,true))!==1024*bpp*n)
            throw Error('incorrect heap requirement');
          texture(cmd,id,v,519);
          const t=objects.get(id);
          scratch.push(t.handle);
          const physical=n===2?4:n;
          if(t.samples!==n||t.handle.sampleCount!==physical||t.size!==1024*bpp*physical)
            throw Error('incorrect physical texture size');
          return t;
        }
        const target=tex(4,fmt),input=tex(3);
        gpu.queue.writeTexture({texture:input.handle},new Uint32Array(1024).fill(trial===2?0xff3f205f:0xff9f807f),{bytesPerRow:128},size);
        const pass=new DataView(new ArrayBuffer(240));
        for(const [p,n] of [[0,1],[152,4],[200,2],[204,1]])pass.setUint32(p,n,true);
        if(samples>1){
          tex(5,fmt,samples);tex(6,250,samples);
          for(const [p,n] of [[24,6],[48,2],[152,5],[160,4],[204,2]])pass.setUint32(p,n,true);
          pass.setFloat64(40,trial===6?0:1,true);
          const otherDepth={...objects.get(6),samples:samples===2?4:2};
          const wrong=new Map(objects).set(6,otherDepth);
          let reason='';
          try{new Render(pass,{...cmd,objects:wrong});}catch(e){reason=e.message;}
          if(!reason.includes('depth dimensions'))throw Error('logical sample mismatch ignored');
        }
        const encoder=gpu.createCommandEncoder();
        const render=new Render(pass,cmd,(id,at,n)=>{
          const b=objects.get(id);
          if(at<0||at+n>b.size)throw Error('bad test range');
          return b.handle;
        },encoder,scratch,()=>{},()=>{});
        let next=8;
        const buffer=(stage,i,array)=>{
          const size=array.byteLength;
          const handle=gpu.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC});
          scratch.push(handle);gpu.queue.writeBuffer(handle,0,array);
          objects.set(next,{kind:'buffer',handle,size});stage.set(i,[next++,0]);
        };
        const position=new Float32Array([-1,-1,.1,3,-1,.1,-1,3,.1]);
        if(trial===3)for(let i=0;i<9;i+=3)position[i]+=3;
        buffer(render.vertex,0,position);buffer(render.vertex,8,position);
        buffer(render.vertex,1,new Float32Array([0,0,1,0,0,1,0,0,1]));
        buffer(render.vertex,2,new Float32Array([0,0,2,0,0,2]));
        const uniforms=new Float32Array([1,0,0,0]);
        new Uint16Array(uniforms.buffer).set([0,15360,15360,0,0,trial===5?15360:0],2);
        for(const stage of [render.vertex,render.fragment])buffer(stage,3,uniforms);
        const geom=new Float32Array(36);
        for(const i of [0,5,10,15,20,21,22])geom[i]=1;
        new Uint16Array(geom.buffer).set([15360,15360,15360],66);
        buffer(render.vertex,4,geom);
        buffer(render.vertex,9,new Float32Array([1,1,1,0]));
        buffer(render.fragment,5,new Uint16Array([trial===1?14336:15360,15360,0,0]));
        const constants=new Uint16Array(14);constants.fill(15360,0,11);
        buffer(render.fragment,6,constants);
        buffer(render.fragment,7,new Uint16Array(44).fill(14336));
        for(let i=0;i<(flags&1?11:6);i++)render.textures.set(i,input);
        if(trial===4)render.textures.set(11,input);
        if(trial===5&&pipe.mercury.secondary){
          const second=tex(7);
          gpu.queue.writeTexture({texture:second.handle},new Uint32Array(1024).fill(0xff3f205f),{bytesPerRow:128},size);
          for(let i=6;i<11;i++)render.textures.set(i,second);
        }
        render.pipeline=pipe;
        if(samples>1)render.ds={depthWriteEnabled:true,depthCompare:'less'};
        render.draw(0,3,1,0);render.end();
        const read=gpu.createBuffer({size:256,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
        encoder.copyTextureToBuffer({texture:target.handle,origin:[16,16]},{buffer:read},[1,1]);
        gpu.queue.submit([encoder.finish()]);
        const error=await gpu.popErrorScope();
        if(error)throw Error(error.message.slice(0,380));
        await read.mapAsync(GPUMapMode.READ);
        pixels.push([...new Uint8Array(read.getMappedRange()).slice(0,4)]);
        read.unmap();read.destroy();
        for(const obj of scratch)obj.destroy();
      }
      rows.push({flags,samples,pixels});
      const bad=async (at,value)=>{
        const d=desc.slice();d[at]=value;
        objects.delete(2);
        await pipeline(cmd,2,d,1);
        if(objects.has(2)||!notes.at(-1)?.includes('Pipeline rejected'))throw Error('invalid specialization accepted');
      };
      await bad(568,2);
      await bad(564,3);
      await bad(560,0);
      await bad(96,3);
      if(samples===2){await bad(128,80);await bad(104,0);}
    }
    gpu.destroy();
    return rows;
  },readFileSync('tmp/mercury/target/wasm32-unknown-unknown/release/tabphone_metal.wasm').toString('base64'));
  console.log(JSON.stringify({browser:browser.version(),result}));
  assert.deepEqual(errors,[]);assert.deepEqual(before,stamp());
  for(const row of result.filter(r=>r.samples===2))
    assert.deepEqual(row.pixels,result.find(r=>r.samples===4&&r.flags===row.flags).pixels);
  for(const {flags,samples,pixels:[full,half,texture,empty,dark,secondary,occluded]} of result){
    assert.equal(full[3],255);assert.equal(half[3],128);assert.equal(empty[3],0);
    assert.equal(dark[3],255);assert.notDeepEqual(full,texture);assert.notDeepEqual(full,dark);
    if(flags&1)assert.notDeepEqual(secondary,full);else assert.deepEqual(secondary,full);
    if(samples>1)assert.deepEqual(occluded,empty);
  }
}finally{await browser.close();}
