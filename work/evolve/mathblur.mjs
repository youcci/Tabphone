import fs from 'node:fs';
import {compile} from '../app/metal-pipeline.mjs';
const a=(await WebAssembly.instantiate(fs.readFileSync('metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm'))).instance.exports;
const b=fs.readFileSync(0);
for(let p=80;p<92;p++){
try{const {code}=compile(a,{bytes:b,size:b.length,kind:"library",next:b.length},p);if([81,83,84,86].includes(p))console.log(p,code.split("\n").filter(x=>x.startsWith("v")&&!x.startsWith("var")).slice(-11).join("\n"));}
catch(err){console.log(p,err.message)}}
