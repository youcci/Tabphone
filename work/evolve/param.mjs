import fs from 'node:fs';
import {compile} from '../app/metal-pipeline.mjs';
const a=(await WebAssembly.instantiate(fs.readFileSync('metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm'))).instance.exports;
const b=fs.readFileSync(0);
for(let i=0;i<20;i++){const p=76; const par=new Uint8Array(40);par[0]=i>>1;par[4]=53;par[8]=i%2;
try{const {code}=compile(a,{bytes:b,size:b.length,kind:"library",next:b.length},p,par);console.log(i,code.length,code.split('\n').filter(l=>l.includes('geometry[')||l.includes('image0')||l.includes('noise,')).length);}
catch(err){console.log(i,err.message)}}
