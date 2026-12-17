import fs from 'node:fs';
import {compile} from '../app/metal-pipeline.mjs';
const a=(await WebAssembly.instantiate(fs.readFileSync('metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm'))).instance.exports;
const b=fs.readFileSync(0);
const {v,f}=JSON.parse(fs.readFileSync('liveboot/first.log','utf8').trim().split('\n').filter(l=>l.startsWith("INSPECT {")&&l.includes('"f":')).at(-1).slice(8));
for(const [p,arr] of [[9,v],[10,f]]){
const c=new Uint32Array(10*arr.length);arr.forEach((v,i)=>c.set(v,i*10));
try{const {code,resources}=compile(a,{bytes:b,size:b.length,kind:"library",next:b.length},p,new Uint8Array(c.buffer));console.log(p,code.length,resources);}
catch(err){console.log(p,err.message)}}
