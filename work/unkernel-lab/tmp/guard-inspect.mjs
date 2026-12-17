import {build} from 'esbuild';
import {readFileSync as file} from 'node:fs';
const r=await build({entryPoints:['vendor/js/core/jit.ts'],bundle:true,format:'esm',write:false});
const {JitHost}=await import('data:text/javascript;base64,'+Buffer.from(r.outputFiles[0].contents).toString('base64'));
for (let key of process.argv.slice(2)){
let jit=new JitHost({memory:()=>instance.exports.memory,memory64:()=>true});
const {instance}=await WebAssembly.instantiate(file('tmp/harness-'+key+'/jit.wasm'),{
    env:{host_now_ns:()=>performance.now()*1e6,host_write(fd,p,n){
          const s=new TextDecoder().decode(new Uint8Array(instance.exports.memory.buffer,Number(p),Number(n)));
          if(fd===1)console.log(key,s.trim());
    }},unkernel:jit.imports()});
const e=instance.exports;
jit.attach(e);
let elf=file('tmp/harness-fold/colliding.elf');
const argv=new TextEncoder().encode('colliding\0');
const size=argv.length+elf.length;
const ptr=Number(e.kwh_buf(BigInt(size)));
const dst=new Uint8Array(e.memory.buffer,ptr,size);
dst.set(elf);dst.set(argv,elf.length);
const result=e.kwh_run(BigInt(elf.length),BigInt(argv.length),1);
if(result)throw Error('harness error '+result);
console.log('modules',jit.stats.compiled);
let buf=Buffer.from(e.memory.buffer,0,64<<20);let off=[];
for(let pc of [0x240000,0x240018,0x24001c,0x240020,0x240024,0x240028,0x240030,0x280000,0x290004,0x2a0008,0x2b000c]){
    const needle=Buffer.alloc(8);needle.writeUInt32LE(pc,0);
    for(let i=buf.indexOf(needle);i>=0 && i<buf.length-56;i=buf.indexOf(needle,i+8)){
        const end=buf.readUInt32LE(i+24);
        if(i%8===0&&end>=pc&&end<=pc+256&&buf.readUInt32LE(i+28)===0&&buf.readUInt16LE(i+38)>0&&buf.readUInt16LE(i+38)<65){
            off.push([i,pc.toString(16),end.toString(16),buf.readUInt16LE(i+38),buf.readUInt32LE(i+48)])}
    }
}
console.log(off.sort((a,b)=>a[0]-b[0]))
}
