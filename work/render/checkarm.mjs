import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
const raw=execFileSync('python3',['render/checkarm.py']);
const strip=async(p,globalName)=>(await build({entryPoints:[p],bundle:true,format:'iife',globalName,write:false,external:['node:*'],define:{'import.meta.url':'self.location.href'}})).outputFiles[0].text;
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
const page=await browser.newPage();
await page.goto(fs.readFileSync('perf/endpoint','utf8').trim()+'/renderjit.html');
await page.addScriptTag({content:await strip('Vetro/web/node/vetro.mjs','API')});
await page.addScriptTag({content:await strip('app/blend.mjs','Bridge')});
const results=await page.evaluate(async data=>{
const {exports}=await API.instantiate(Uint8Array.fromBase64(document.getElementById('wasm').textContent));
const vm=new API.Machine(exports,{cpus:1,ramSize:64n<<20n,devices:0});
const addr=0x40080000n;
const bytes=Uint8Array.fromBase64(data),v=new DataView(bytes.buffer);
if(!vm.loadRaw(addr,bytes,addr))throw Error('loadRaw');
const status=vm.run(215000);
const regs=vm.registersText().slice(0,75);
const d=await (await navigator.gpu.requestAdapter()).requestDevice();
const q=new Bridge.BlendQueue(d,[]);
await q.start();
const c={},results=[];
for(let j=0;j<24;j++){
 const z=j>>2,mask=[2,3,5].includes(z),bpp=mask?1:4;
 const params=0x4000+256*j, field=o=>v.getInt32(params+o,true);
 const pair=new Uint8Array(20*127),words=new Uint32Array(pair.buffer);
 const clamp=t=>Math.max(0,Math.min(0x7fffff,t));
 for(let i=0;i<127;i++){
   const x=field(52)+field(56)*i-32768,y=field(60)+field(64)*i-32768;
   for(let p=0;p<4;p++){
     const a=clamp(x+(p&1)*65536)>>16,b=clamp(y+(p>>1)*65536)>>16;
     const at=0x10000+1024*b+bpp*a;
     words[i*5+p]=mask?bytes[at]*0x1010101:v.getUint32(at,true);
   }
   words[i*5+4]=(clamp(x)>>8&255)|(clamp(y)&0xff00);
 }
 await q.run(c,pair,127,mask?4:2,pair.length);
 const actual=vm.readPhys(addr+BigInt(0x6000+j*1024),4*127);
 results.push(actual.findIndex((b,i)=>b!==pair[i]));
}
q.release(c);q.close();d.destroy();
return {status,regs,results};
},raw.toString('base64'));
console.log(results);
assert.ok(results.results.every(k=>k===-1));
}finally{await browser.close()}
