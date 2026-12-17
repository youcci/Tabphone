import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
const {instance:{exports:api}}=await WebAssembly.instantiate(fs.readFileSync('metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm'));
const log=fs.readFileSync('vgpu/research/system2.log','utf8');
const lib=execFileSync('node',['metal/file.mjs'],{maxBuffer:10<<20});
for(const p of [9,10]){
for(let i=1;i<=2;i++){
 const rows=log.split(p===9?'META 64 ':'META 72 ')[i].split('\n')[0].trim().split(' ').map(row=>row.split(',').map(Number));
 const data=new Uint32Array(rows.length*10);
 rows.forEach((v,i)=>data.set(v,i*10));
 let groups={};
 for(let j=-1;j<0;j++){
  const [id,ty,val]=j<0?[-1,0,0]:rows[j];
  if(j>=0)data[j*10+2]=Number(!val);
  const ptr=api.reserve(lib.length+data.byteLength);
  const mem=new Uint8Array(api.memory.buffer);
  mem.set(lib,ptr);mem.set(new Uint8Array(data.buffer),ptr+lib.length);
  const n=api.compile_with_constants(p,data.byteLength);
  const result=n<0?new TextDecoder().decode(new Uint8Array(api.memory.buffer,api.result(),-n)):'ok'+api.fixed_bindings();
  if(n>0)console.log(p,i,new TextDecoder().decode(new Uint8Array(api.memory.buffer,api.result(),n)).split('\n').filter(l=>l.includes('.uv')||l.includes('a2')||l.includes('a4')||l.includes('metalData[27]')||l.includes('.color')||l.includes('textureSample')).join('\n'));
  if(j>=0)data[j*10+2]=val;
 }
 console.log(p,i,groups)
}}
