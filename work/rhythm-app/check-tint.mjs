// Test the production Worker, queue, GPU shader and readback against
// Vetro's independent bit-exact single-precision implementation.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
const path=name=>fileURLToPath(new URL(name,import.meta.url));
const buildDir=path('../Vetro/target/pixel-tests/');
fs.mkdirSync(buildDir,{recursive:true});
const binary=buildDir+'verify_tint';
execFileSync('rustc',['+stable','--edition','2024','-O',path('verify-tint.rs'),'-o',binary]);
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
    if(!q.pipelines?.[API.TINT]){
      const info=await d.createShaderModule({code:Bridge.tintShader}).getCompilationInfo();
      throw Error(info.messages.map(x=>x.message).join('\n')||'Tint pipeline unavailable');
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
        data.set(input.subarray(offset,offset+80+4*n));
        offset+=80+4*n;
        if(!run(0,n,API.TINT))return postMessage({failed:n});
        const expected=new Uint32Array(input.buffer,offset,n);
        const actual=new Uint32Array(memory.buffer,0,2*n);
        for(let i=0;i<n;i++){
          const status=actual[n+i];
          if(status===1){rejected++;continue;}
          if(status!==0||actual[i]!==expected[i])
            return postMessage({jobs,n,i,status,got:actual[i],want:expected[i]});
          accepted++;
        }
        offset+=4*n;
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
        setTimeout(()=>fail(Error('WebGPU tint test timed out')),10000);
      });
    }finally{w.terminate();URL.revokeObjectURL(url);q.close();d.destroy();}
  },{source:worker,cases});
  console.log('QuartzCore BGRA8 tints vs ARM64 FMLA',result);
  assert.deepEqual(errors,[]);
  assert.equal(result.jobs,39);
  assert.equal(result.accepted+result.rejected,136031);
  assert.ok(result.accepted>80000&&result.rejected>4096);
}finally{await browser.close();}
