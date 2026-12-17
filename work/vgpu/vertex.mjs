import fs from 'node:fs';
const mod=await WebAssembly.compile(fs.readFileSync('metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm'));
console.log(WebAssembly.Module.imports(mod));
const data=fs.readFileSync(0);
const {exports:a}=await WebAssembly.instantiate(mod);
const p=a.reserve(data.length);
new Uint8Array(a.memory.buffer,p,data.length).set(data);
const len=a.compile(4);
const wg=new TextDecoder().decode(new Uint8Array(a.memory.buffer,a.result(),Math.abs(len)));
console.log(len,len<0?wg:'compiled',a.memory.buffer.byteLength);
const uses={};
for(const m of wg.matchAll(/v(\d+)=airSdf/g)){
 const k=wg.match(new RegExp('v(\\d+)=v'+m[1]+';'))?.[1];
 if(k) for(const lane of wg.matchAll(new RegExp('v'+k+'\\[(\\d)\\]','g')))uses[lane[1]]=(uses[lane[1]]||0)+1;
}
console.log('sdf lanes',uses);
const lines=wg.split('\n'),deps={};
for(const line of lines){
 const name=line.match(/^(v\d+)=/)?.[1];
 if(!name)continue;
 const data=line.split('=')[1];
 const obj={};
 for(const n of data.match(/v\d+/g)||[])Object.assign(obj,deps[n]);
 if(data.includes('airSdf'))obj.sdf=true;
 if(obj.sdf&&data.match(/^v\d+\[\d\];/))obj.lane=data.match(/\[(\d)\]/)[1];
 if(data.startsWith('fwidth'))console.log('fwidth lane',obj.lane);
 if(data.startsWith('vec2')&&obj.sdf)console.log('vector from lanes',data.match(/\[\d\]/g));
 deps[name]=obj;
}
