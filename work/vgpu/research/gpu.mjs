import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';
import {pipeline} from '../../app/metal-pipeline.mjs';
import {build} from 'esbuild';
import {pathToFileURL} from 'node:url';
const {outputFiles:[compiled]}=await build({entryPoints:['app/metal-pipeline.mjs'],bundle:true,format:'iife',globalName:'Guest',write:false});
const profile=fs.readFileSync('vgpu/research/system.log','utf8');
const lib=execFileSync('node',['metal/file.mjs'],{maxBuffer:10<<20});
const data=Buffer.alloc(5000);
let at=496;
for(const [p,n] of [[40,'fixed_vert_lph_spc'],[48,'fixed_frag_lph_cph']]){
 data.writeUInt32LE(at,p);data.writeUInt32LE(n.length,p+4);data.write(n,at);at+=n.length;
}
at=Math.ceil(at/8)*8;
for(const p of [64,72]){
 const rows=profile.split('META '+p+' ')[1].split('\n')[0].trim().split(' ');
 data.writeUInt32LE(at,p);data.writeUInt32LE(rows.length,p+4);
 rows.forEach(v=>{v.split(',').forEach((value,i)=>data.writeUInt32LE(+value,at+i*4));at+=40;});
}
function ints(at,values){values.forEach((v,i)=>data.writeUInt32LE(v,at+4*i));}
ints(80,[at,1,at+16,4,1,1,0,0,4]);ints(128,[80,0,1,0,0,1,0,0,15]);
ints(at,[0,40,1,1,0,31,0,0,1,29,16,0,2,29,24,0,3,27,32,0]);
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
 const page=await browser.newPage();
 await page.goto(pathToFileURL(process.cwd()+'/Tabphone.html').href);
 await page.addScriptTag({content:compiled.text});
 console.log(await page.evaluate(async({data,lib})=>{
 const bytes=t=>Uint8Array.fromBase64(t);
 const gpu=await (await navigator.gpu.requestAdapter()).requestDevice();
 const {instance}=await WebAssembly.instantiate(bytes(document.querySelector('#metal-wasm').textContent));
 const l=bytes(lib),objects=new Map([[0,{bytes:l,kind:'library',size:l.length,next:l.length}]]);
 const logs=[];
 await Guest.pipeline({gpu,compiler:instance.exports,objects,log:m=>logs.push(m)},1,bytes(data),0);
 return logs;
 },{data:data.toString('base64'),lib:lib.toString('base64')}));
}finally{await browser.close();}
