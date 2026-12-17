import fs from 'node:fs';
import {compile} from '../app/metal-pipeline.mjs';
const a=(await WebAssembly.instantiate(fs.readFileSync('metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm'))).instance.exports;
const b=fs.readFileSync(0);
for(let p=80;p<96;p++){
try{const {code}=compile(a,{bytes:b,size:b.length,kind:"library",next:b.length},p);if([94,95].includes(p))console.log(p,code.split("\n").filter(x=>x.startsWith("v")&&!x.startsWith("var")).slice(0,23).join("\n"));}
catch(err){console.log(p,err.message)}}
