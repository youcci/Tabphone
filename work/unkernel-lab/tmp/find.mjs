import fs from 'node:fs';
for(let f of ['android.wasm','tmp/smp.wasm']){
const a=fs.readFileSync(f),mod=new WebAssembly.Module(a),imports=WebAssembly.Module.imports(mod).filter(x=>x.kind==='function');
let bytes=new Uint8Array(WebAssembly.Module.customSections(mod,'name')[0]),p=0;
function leb(){let s=1,x=0,c;do{c=bytes[p++];x+=(c&127)*s;s*=128;}while(c&128);return x;}
function str(){let len=leb(),x=new TextDecoder().decode(bytes.subarray(p,p+len));p+=len;return x;}
let names={};
while(p<bytes.length){let t=bytes[p++],n=leb(),end=p+n;if(t===1){for(let i=leb();i--;){let ix=leb();names[ix]=str()}}p=end}
bytes=a;p=8;
while(p<bytes.length){let t=bytes[p++],n=leb(),end=p+n;if(t===10){let count=leb();for(let i=0;i<count;i++){let ix=i+imports.length,size=leb(),s=p,name=names[ix],b=a.subarray(p,p+size);
if((name?.match(/a64\.(ops|decode|tier)|jitcore.*install|kw_.*run|kw_.*init|lookupIn/)&&size>200)||/\.L(kw|emu|a64)/.test(name)&&b.indexOf(Buffer.from([0x41,0x80,0x80,8]))>=0)console.log(f,ix,name,s.toString(16),size,(s-0xb54e).toString(16));p+=size;}}p=end}
}
