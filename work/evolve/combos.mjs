import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {compile} from '../app/metal-pipeline.mjs';
const {instance:{exports:api}}=await WebAssembly.instantiate(fs.readFileSync('metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm'));
const log=fs.readFileSync('vgpu/research/system2.log','utf8');
const lib=execFileSync('node',['metal/file.mjs'],{maxBuffer:10<<20});
const rows=log.split('META 72 ')[1].split('\n')[0].trim().split(' ').map(row=>row.split(',').map(Number));
const data=new Uint32Array(rows.length*10);
rows.forEach((v,i)=>data.set(v,i*10));
let groups={};
for(let j=0;j<64;j++){
 let bits='';
 [7,15,53,28,32,51].forEach((id,i)=>{const b=(j>>i)&1;bits+=b;data[rows.findIndex(x=>x[0]===id)*10+2]=b;});
 let result;
 try{
  const {code,resources}=compile(api,{kind:'library',size:lib.length,bytes:lib,next:lib.length},10,new Uint8Array(data.buffer));
  result='ok'+resources;
 }catch(e){result=e.message;}
 (groups[result]??=[]).push(bits)
}
console.log(groups)
