import fs from 'node:fs';
import {compile} from '../app/metal-pipeline.mjs';
const a=(await WebAssembly.instantiate(fs.readFileSync('metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm'))).instance.exports;
const b=fs.readFileSync(0);
const rows=fs.readFileSync('liveboot/constants.txt','utf8').trim().split('META 72 ')[1].split(' ').map(row=>row.split(',').map(Number));
const data=new Uint32Array(rows.length*10);
rows.forEach((v,i)=>data.set(v,i*10));
const pending={};
function run(override){
 const tmp=data.slice();
 for(const [id,val] of Object.entries(override))tmp[10*rows.findIndex(x=>x[0]==id)+2]=val;
 try{const {code,resources}=compile(a,{bytes:b,size:b.length,kind:"library",next:b.length},10,new Uint8Array(tmp.buffer));console.log(code.split("\n").filter(x=>!x.startsWith("var")).join("\n"));}
 catch(e){(pending[e.message]??=[]).push(override);}
}
if(process.argv.length>2){for(const x of process.argv.slice(2))run(JSON.parse(x));}
else for (const [id,type,val] of rows){
 const max=type===53?1:[28,29,47,48,49].includes(id)?76:[5,32,35,36,51,55,56,57,58].includes(id)?9:3;
 for(let j=0;j<=max;j++) if(j!==val)run({[id]:j});
}
for(const [msg,c] of Object.entries(pending))console.log(msg,c.length,JSON.stringify(c.slice(0,20)))
