// Test the production Worker, queue, GPU shader and readback against
// Vetro's independent bit-exact half-precision implementation.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
const path=name=>fileURLToPath(new URL(name,import.meta.url));
const buildDir=path('../Vetro/target/pixel-tests/');
fs.mkdirSync(buildDir,{recursive:true});
const binary=buildDir+'verify_matrix';
execFileSync('rustc',['+stable','--edition','2024','-O',path('verify-matrix.rs'),'-o',binary]);
const cases=execFileSync(binary,[],{maxBuffer:4<<20}).toString('base64');
const entry=async(name,globalName)=>{
  const {outputFiles:[out]}=await build({entryPoints:[path(name)],bundle:true,format:'iife',globalName,write:false});
  return out.text;
};
const worker=await entry('../Vetro/web/node/blend.mjs','API');
const gpu=await entry('./blend.mjs','Bridge');
const site=process.argv[2];
assert.match(site,/^http:\/\/127\.0\.0\.1:\d+\//);
const browser=await chromium.launch({chromiumSandbox:true,channel:process.env.CHROME?undefined:'chromium',
  executablePath:process.env.CHROME||undefined});
try{
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  await page.goto(site);
  await page.addScriptTag({content:gpu});
  await page.addScriptTag({content:worker});
  const result=await page.evaluate(async({source,cases})=>{
    const d=await (await navigator.gpu.requestAdapter()).requestDevice();
    const slot=API.makeSlot();
    const q=new Bridge.BlendQueue(d,[slot]);
    await q.start();
    if(!q.pipelines?.[API.MATRIX]){
      const info=await d.createShaderModule({code:Bridge.colorShader}).getCompilationInfo();
      throw Error(info.messages.map(x=>x.message).join('\n')||'Matrix pipeline unavailable');
    }
    function test({data:{slot,cases}}){
      const memory=new WebAssembly.Memory({initial:4,maximum:4,shared:true});
      const run=API.blendImport(()=>memory,slot);
      const input=Uint8Array.fromBase64(cases);
      const data=new Uint8Array(memory.buffer);
      let offset=0,accepted=0,rejected=0,jobs=0;
      while(offset<input.length){
        const n=new DataView(input.buffer,offset,4).getUint32(0,true);
        offset+=4;
        data.set(input.subarray(offset,offset+40+8*n));
        offset+=40+8*n;
        if(!run(0,n,API.MATRIX))return postMessage({failed:n});
        const expected=new Uint32Array(input.buffer,offset,3*n);
        const actual=new Uint32Array(memory.buffer,0,3*n);
        for(let i=0;i<n;i++){
          const status=actual[2*n+i];
          if(expected[2*n+i]&32768){
            if(!(status&32768))return postMessage({missingRetry:i,n});
            rejected++;
            continue;
          }
          for(const j of [2*i,2*i+1,2*n+i]){
            if(actual[j]!==expected[j])return postMessage({n,i,j,got:actual[j],want:expected[j]});
          }
          accepted++;
        }
        offset+=12*n;
        jobs++;
      }
      postMessage({jobs,accepted,rejected});
    }
    const url=URL.createObjectURL(new Blob([source,'\nonmessage=',test.toString()],{type:'text/javascript'}));
    const w=new Worker(url);
    try{
      return await new Promise((ok,fail)=>{
        w.onerror=e=>fail(Error(e.message));
        w.onmessage=e=>ok(e.data);
        w.postMessage({slot,cases});
        setTimeout(()=>fail(Error('WebGPU matrix test timed out')),10000);
      });
    }finally{w.terminate();URL.revokeObjectURL(url);q.close();d.destroy();}
  },{source:worker,cases});
  console.log('RenderBox color matrices vs ARM64 FMLA',result);
  assert.deepEqual(errors,[]);
  assert.equal(result.jobs,11);
  assert.equal(result.accepted+result.rejected,73125);
  assert.ok(result.accepted>30000&&result.rejected>0);
}finally{await browser.close();}
