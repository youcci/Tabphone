import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
const {instance:{exports:api}}=await WebAssembly.instantiate(fs.readFileSync('metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm'));
const log=fs.readFileSync('evolve/opt.log','utf8');
const lib=execFileSync('node',['metal/file.mjs'],{maxBuffer:10<<20});
for(const p of [9,10]){
 const rows=log.split(p===9?'META 64 ':'META 72 ')[1].split('\n')[0].trim().split(' ');
 const data=new Uint32Array(rows.length*10);
 rows.forEach((v,i)=>data.set(v.split(',').map(Number),i*10));
 const ptr=api.reserve(lib.length+data.byteLength);
 const mem=new Uint8Array(api.memory.buffer);
 mem.set(lib,ptr);mem.set(new Uint8Array(data.buffer),ptr+lib.length);
 const n=api.compile_with_constants(p,data.byteLength);
 console.log('profile',p,n,n<0?new TextDecoder().decode(new Uint8Array(api.memory.buffer,api.result(),-n)):api.fixed_bindings());
 if(n>0)console.log(new TextDecoder().decode(new Uint8Array(api.memory.buffer,api.result(),n)).split("\n").filter(l=>p===9?/v1[2-9]=|v2[0-2]=/.test(l):/^v(6[3-9]|[7-9][0-9]|10[0-9]|11[0-8])=/.test(l)).join("\n"));
}
