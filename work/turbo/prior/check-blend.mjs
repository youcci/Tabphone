// Exercise the same synchronous worker to asynchronous GPU protocol used
// in the emulator. No guest files are needed.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const entry=async(name,globalName)=>{
  const {outputFiles:[out]}=await build({entryPoints:[fileURLToPath(new URL(name,import.meta.url))],
    bundle:true,format:'iife',globalName,write:false});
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
  const result=await page.evaluate(async source=>{
    const d=await (await navigator.gpu.requestAdapter()).requestDevice();
    const slots=[API.makeSlot(),API.makeSlot()];
    let count=0;
    const queue=new Bridge.BlendQueue(d,slots,()=>count++);
    await queue.start();
    function test({data:{slot,seed,closed}}){
      const memory=new WebAssembly.Memory({initial:20,maximum:20,shared:true});
      const run=API.blendImport(()=>memory,slot);
      const data=new Uint8Array(memory.buffer);
      const times=[];
      let pixels=0;
      for(const size of [65536,1,7,128,255,65537,16384]){
        const n=size*4;
        for(let i=0;i<size;i++){
          const a=(i>>8)&255;
          data.set([i&255,(i+seed)&255,seed,a],i*4);
          data.set([seed,(i*17)&255,(i*3)&255,i&255],n+i*4);
        }
        const src=data.slice(0,n*2);
        const t=run(0,size);
        if(closed){
          postMessage({refused:t===0&&src.every((x,j)=>data[j]===x)});
          return;
        }
        if(!t){postMessage({failed:size});return;}
        times.push(t);
        for(let j=0;j<n;j++){
          const a=src[(j&~3)+3];
          const expected=Math.min(255,src[j]+Math.round(src[j+n]*(255-a)/255));
          if(data[j]!==expected || data[j+n]!==src[j+n]){
            postMessage({size,j,expected,actual:data[j]});return;
          }
        }
        pixels+=size;
      }
      // Every finite binary16 value, including signed zeros and denormals.
      const source=new Uint16Array(memory.buffer),expected=[];
      for(let bits=0;bits<65536;bits++)if((bits&0x7c00)!==0x7c00){
        source[expected.length]=bits;
        expected.push(new Float16Array(memory.buffer,2*expected.length,1)[0]);
      }
      const converted=new Float32Array(memory.buffer);
      for(const size of [expected.length,257]){
        for(let i=0;i<size;i++)new Float16Array(memory.buffer,2*i,1)[0]=expected[i];
        if(!run(0,size,1))return postMessage({failed:size});
        for(let i=0;i<size;i++)if(!Object.is(expected[i],converted[i]))
          return postMessage({i,expected:expected[i],actual:converted[i]});
      }
      postMessage({pixels,times,converted:expected.length});
    }
    const url=URL.createObjectURL(new Blob([source,'\nonmessage=',test.toString()],{type:'text/javascript'}));
    function execute(slot,seed,closed=false){
      return new Promise((ok,fail)=>{
        const w=new Worker(url);
        w.onerror=e=>fail(Error(e.message));
        w.onmessage=e=>{w.terminate();ok(e.data)};
        w.postMessage({slot,seed,closed});
        setTimeout(()=>fail(Error('WebGPU test timed out')),5000);
      });
    }
    const runs=await Promise.all(slots.map((slot,i)=>execute(slot,92+i)));
    queue.close();
    const disabled=await execute(slots[0],92,true);
    const timeout=await execute(API.makeSlot(),95,true);
    d.destroy();
    return {runs,disabled,timeout,count};
  },worker);
  console.log('vImage source-over GPU check',JSON.stringify(result));
  assert.deepEqual(errors,[]);
  assert.equal(result.count,18);
  for(const test of result.runs){assert.equal(test.pixels,147848);assert.equal(test.converted,63488);}
  assert.ok(result.disabled.refused&&result.timeout.refused);
}finally{await browser.close();}
