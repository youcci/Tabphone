import fs from 'node:fs';
import {LocalDisks} from '../Vetro/web/node/page-disk.mjs';
import {saveVM,restoreVM} from '../app/checkpoint.mjs';
import assert from 'node:assert/strict';
const fd=fs.openSync('checkpoints/Interactive.tps','r');
const file={size:fs.fstatSync(fd).size,slice:(i,j)=>[i,j]};
const read=([i,j])=>{
  const data=new Uint8Array(j-i);
  assert.equal(fs.readSync(fd,data,0,data.length,i),data.length);
  return data;
};
const header=JSON.parse(new TextDecoder().decode(read([0,4096])).split('\0')[0]);
const files=header.base.map(([name,size,lastModified])=>({name,size,lastModified}));
const vm={snapshotSaveTo(cb){cb(new Uint8Array(64),0);return 64},snapshotRestoreStream(){}};
const base=new LocalDisks(files);
const config=restoreVM(vm,base,files,file,read);
fs.closeSync(fd);
const packed=saveVM(vm,base,files,config);
const buf=new Uint8Array(await packed.arrayBuffer());
const view={size:packed.size,slice:(i,j)=>buf.subarray(i,j)};
const dest=new LocalDisks(files);
assert.deepEqual(restoreVM(vm,dest,files,view,data=>data),config);
let n=0,saved=0;
for(const id of [0,2]){
 assert.equal(base.layers[id].size,dest.layers[id].size);
 for(const [index,value] of base.layers[id]){
   if(!Buffer.from(value.buffer,value.byteOffset,4096).equals(dest.layers[id].get(index)))throw Error('mismatch');
   n++;
 }
}
console.log('Verified pages',n,'saved bytes',file.size-header.bytes-header.hints+64-packed.size);
