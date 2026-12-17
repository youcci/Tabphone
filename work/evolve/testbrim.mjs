import fs from 'node:fs';
import {compile} from '../app/metal-pipeline.mjs';
const a=(await WebAssembly.instantiate(fs.readFileSync('metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm'))).instance.exports;
const b=fs.readFileSync(0);
for(let p=111;p<114;p++){
try{const {code}=compile(a,{bytes:b,size:b.length,kind:"library",next:b.length},p);console.log(p,code.length,code.split('\n').filter(l=>l.includes('textureSample')).length);}
catch(err){console.log(p,err.message)}}
