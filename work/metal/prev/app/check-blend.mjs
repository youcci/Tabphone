import {checkHalfSpans} from './span-cases.mjs';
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
    const materials=[];
    const queue=new Bridge.BlendQueue(d,slots,()=>count++,kind=>materials.push(kind));
    await queue.start();
    function test({data:{slot,seed,closed}}){
      const memory=new WebAssembly.Memory({initial:20,maximum:20,shared:true});
      const run=API.blendImport(()=>memory,slot);
      const data=new Uint8Array(memory.buffer);
      const times=[];
      if(!closed){
        // No readback. The app can only send a material kind and the
        // four input bytes must be untouched on return.
        data.set([seed-90,0,0,0],7);
        if(!run(7,1,API.MATERIAL)||new DataView(memory.buffer).getUint32(7,true)!==seed-90)
          return postMessage({materialFailed:true});
      }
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
      // Color and mask spans with both rising and falling ramps,
      // boundaries, half ties and workgroup tails. Compute the reference
      // via weighted sums instead of reproducing the shader.
      let sampled=0,packed=0;
      for(const op of [API.SAMPLE,API.MASK]){
        for(const n of [1,127,129,256,4096]){
          const want=new Uint8Array(n*4);
          const mix=(l,r,t)=>Math.floor(((256-t)*l+t*r+128)/256);
          for(let i=0;i<n;i++){
            const start=i*20,x=i&255,y=(i*41+128)&255;
            for(let j=0;j<16;j++)data[start+j]=(i*29+seed+((op===API.MASK?j&~3:j)*79))&255;
            data.set([x,y,0,0],start+16);
            for(let c=0;c<4;c++){
              const a=start+c;
              want[4*i+c]=mix(mix(data[a],data[a+8],y),mix(data[a+4],data[a+12],y),x);
            }
          }
          if(!run(0,n,op))return postMessage({failed:op,n});
          for(let i=0;i<want.length;i++)if(data[i]!==want[i])
            return postMessage({op,i,actual:data[i],expected:want[i]});
          sampled+=n;
        }
      }
      // Every finite half plus every positive and negative midpoint
      // between adjacent half values (including both sides of zero).
      const f32=new Float32Array(memory.buffer),halves=new Float16Array(memory.buffer);
      const tiny=new Float16Array(2);
      let count=0;
      for(const v of expected)f32[count++]=v;
      for(let word=0;word<0x7bff;word++){
        new Uint16Array(tiny.buffer).set([word,word+1]);
        const tie=(tiny[0]+tiny[1])/2;
        f32[count++]=tie;f32[count++]=-tie;
      }
      const ref=Float16Array.from(f32.subarray(0,count));
      if(!run(0,count/2,API.PACK))return postMessage({failed:API.PACK});
      for(let i=0;i<count;i++)if(!Object.is(halves[i],ref[i]))
        return postMessage({i,actual:halves[i],expected:ref[i]});
      packed=count;
      if(run(0,4097,API.SAMPLE)||run(0,1,77)||run(0,0,API.PACK))
        return postMessage({invalidJobAccepted:true});
      const halfSpans=checkHalfSpans(data,n=>run(0,n,API.SAMPLE_HALF));
      postMessage({pixels,times,converted:expected.length,sampled,packed,halfSpans});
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
    return {runs,disabled,timeout,count,materials};
  },worker+'\n'+checkHalfSpans.toString());
  console.log('QuartzCore and vImage GPU check',JSON.stringify(result));
  assert.deepEqual(errors,[]);
  assert.equal(result.count,82);
  assert.deepEqual(result.materials.sort(),[2,3]);
  for(const test of result.runs){assert.equal(test.pixels,147848);assert.equal(test.converted,63488);assert.equal(test.sampled,9218);assert.equal(test.packed,126974);assert.equal(test.halfSpans,67968);}
  assert.ok(result.disabled.refused&&result.timeout.refused);
}finally{await browser.close();}
