import fs from 'node:fs';
import {compile} from '../app/metal-pipeline.mjs';
const a=(await WebAssembly.instantiate(fs.readFileSync('metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm'))).instance.exports;
const b=fs.readFileSync(0);
for(let p=80;p<92;p++){
try{const {code}=compile(a,{bytes:b,size:b.length,kind:"library",next:b.length},p);if([82,84,85,86].includes(p))console.log(p,code.split("\n").filter(x=>x.startsWith("v")&&!x.startsWith("var")).filter(x=>x.includes("metalData[4]")||x.includes("metalData[5]")||x.includes("* v")||x.includes("fma(")||x.includes("metalData[6]")).join("\n"));}
catch(err){console.log(p,err.message)}}
