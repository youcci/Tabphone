import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
const path=name=>fileURLToPath(new URL(name,import.meta.url));
const buildDir=path('../Vetro/target/pixel-tests/');
fs.mkdirSync(buildDir,{recursive:true});
const binary=buildDir+'verify_merge';
execFileSync('rustc',['+stable','--edition','2024','-O',path('verify-merge.rs'),'-o',binary]);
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
    if(!q.pipelines?.[API.MERGE_TABLE]){
      const info=await d.createShaderModule({code:Bridge.mergeShader}).getCompilationInfo();
      throw Error(info.messages.map(x=>x.message).join('\n')||'Merge pipeline unavailable');
    }
    if(!q.pipelines?.[API.LUMA_TABLE]){
      const info=await d.createShaderModule({code:Bridge.lumaShader}).getCompilationInfo();
      throw Error(info.messages.map(x=>x.message).join('\n')||'Luma pipeline unavailable');
    }
    function test({data:{slot,cases}}){
      const memory=new WebAssembly.Memory({initial:16,maximum:16,shared:true});
      const run=API.blendImport(()=>memory,slot);
      const expected=new Uint32Array(Uint8Array.fromBase64(cases).buffer);
      const actual=new Uint32Array(memory.buffer);
      new Float32Array(memory.buffer)[0]=129/16384;
      const us=run(0,65536,API.MERGE_TABLE);
      if(!us)return postMessage({failed:true});
      for(let i=0;i<expected.length;i++){
        if(expected[i]!==actual[i])return postMessage({index:i>>2,word:i&3,got:actual[i],want:expected[i]});
      }
      actual[0]=256;
      const lumaUs=run(0,65536,API.LUMA_TABLE);
      if(!lumaUs)return postMessage({lumaFailed:true});
      for(let i=0;i<65536;i++){
        const a=i>>>8,y=i&255;
        const f=Math.floor((y+1)*y/256);
        const k=Math.floor((f+1)*f/256)+1;
        const want=k+65536*(256-Math.floor(a*k/256));
        if(actual[i]!==want)return postMessage({index:i,got:actual[i],want});
      }
      postMessage({entries:expected.length/4,microseconds:us,lumaEntries:65536,lumaUs});
    }
    const url=URL.createObjectURL(new Blob([source,'\nonmessage=',test.toString()],{type:'text/javascript'}));
    const w=new Worker(url);
    try{
      return await new Promise((ok,fail)=>{
        w.onerror=e=>fail(Error(e.message));
        w.onmessage=e=>ok(e.data);
        w.postMessage({slot,cases});
        setTimeout(()=>fail(Error('WebGPU merge test timed out')),10000);
      });
    }finally{w.terminate();URL.revokeObjectURL(url);q.close();d.destroy();}
  },{source:worker,cases});
  console.log('QuartzCore merge and luma tables vs reference',result);
  assert.deepEqual(errors,[]);
  assert.equal(result.entries,65536);
  assert.equal(result.lumaEntries,65536);
}finally{await browser.close();}
