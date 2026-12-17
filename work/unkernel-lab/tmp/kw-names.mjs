import fs from 'node:fs';
const buf=fs.readFileSync(process.argv[2]);
let pos=8,idxToName=new Map(),types=[],code=[],imports=0;
function leb(){let n=0,s=0,b;do{b=buf[pos++];n+=(b&127)*2**s;s+=7}while(b&128);return n;}
function str(){let size=leb(),a=pos;pos+=size;return buf.toString('utf8',a,pos)}
while(pos<buf.length){
 const id=buf[pos++],size=leb(),next=pos+size;
 if(id===0&&str()==='name')while(pos<next){
   const sub=buf[pos++],bytes=leb(),end=pos+bytes;
   if(sub===1)for(let k=leb();k;k--){const i=leb(),n=str();idxToName.set(i,n);}
   pos=end;
 }
 if(id===10)for(let k=leb();k;k--){const bytes=leb();code.push({start:pos,bytes});pos+=bytes}
 pos=next;
}
imports=WebAssembly.Module.imports(new WebAssembly.Module(buf)).filter(i=>i.kind==='function').length;
let report=code.map((r,i)=>({...r,i:i+imports,n:idxToName.get(i+imports)})).sort((a,b)=>b.bytes-a.bytes);
console.log(report.filter(x=>/user_mode_loop|kw_run$|runOps|lookupSlow|Blocks.validate|\.tier\.run|kw_secondary_entry|epochCatchUp|a64\.decode\.exec/.test(x.n)).slice(0,23));
