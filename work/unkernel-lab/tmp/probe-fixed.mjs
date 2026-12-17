import {quartzLibrary} from '../../app/quartz-library.mjs';
import {openAsBlob,readFileSync} from "node:fs";
import {compile} from '../../app/metal-pipeline.mjs';
import fs from 'node:fs';
const fd=fs.openSync("../inputs/data.img","r");
const lib=await quartzLibrary({size:fs.fstatSync(fd).size,slice:(start,end)=>({arrayBuffer(){const a=new Uint8Array(end-start);fs.readSync(fd,a,0,a.length,start);return a.buffer;}})});
fs.closeSync(fd);
const kind={kind:'library',size:lib.length,bytes:lib,next:lib.length};
if(process.argv[2]==='--stream'){process.stdout.write(lib);process.exitCode=0;}else{
const path='../metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm';
const {instance:{exports:api}}=await WebAssembly.instantiate(readFileSync(process.env.AIR_ENGINE||path));
const trials=readFileSync(process.argv[2],"utf8").trim().split('\n').map(l=>JSON.parse(l));
const counts={},one={},fail=[];
function run(k,tex){
 const bytes=new Uint8Array(tex.length*40),view=new DataView(bytes.buffer);
 tex.forEach(([a,t,c],i)=>{view.setUint32(i*40,a,true);view.setUint32(i*40+4,t,true);view.setUint32(i*40+8,c,true);});
 try{
  const {code,resources}=compile(api,kind,10,bytes);
  if(process.env.DETAIL&&k===process.env.DETAIL)console.log(code);
  if(process.env.TABLE)console.log(k,resources.toString(16),((resources>>>17)&127)*8,code.length);if(!counts.ok)counts.ok=0;counts.ok++;
 }catch(e){let text=e.message;if(process.env.TABLE)console.log(k,text);
 counts[text]=(counts[text]||0)+1;
 one[text]??=k;
 if(text.includes('dynamic index'))fail.push(k);
 }
}
for(const [i,t] of trials.entries()){
 if(t.rows!==t.params.length)t.params.push([59,52,0],[60,52,0],[61,50,0],[62,50,0]);
 run('trial'+i,t.params);
}
for(const i of process.argv.slice(3).map(Number)){
 const p=trials[i].params;
 for(const [a,t,c] of p){
  for(const s of t===53?[1-c]:[0,1,2,3,4,5,6,7,8,9,10,11,12,16,24,32,63]){
   if(c===s)continue;
   run('trial'+i+'#'+a+'='+s,p.map(v=>v[0]===a?[a,t,s]:v));
  }
 }
}
console.log(counts,one,fail.slice(0,20));
}
