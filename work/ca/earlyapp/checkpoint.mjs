// A checkpoint contains private live guest memory. Use only locally.
// The header describes the three unchanged file dependencies, followed by
// Vetro's compressed stream, two disks’ dirty 4K pages and optional JIT hints.
const hintLimit=9*131072;
const headSize=4096, stride=4100, group=512;
const fingerprint=files=>files.map(f=>[f.name,f.size,f.lastModified]);
// A sampled hash only finds a candidate. Compare every byte before
// referring to a page. A collision simply costs an extra stored page.
function pageKey(data){
  const words=new DataView(data.buffer,data.byteOffset,data.byteLength);
  let hash=0;
  for(let offset=0;offset<4096;offset+=68)
    hash=Math.imul(hash^words.getUint32(offset,true),0x9e3779b1);
  return hash;
}
function equalPage(a,b){
  if(a===b)return true;
  const left=new DataView(a.buffer,a.byteOffset,4096);
  const right=new DataView(b.buffer,b.byteOffset,4096);
  for(let i=0;i<4096;i+=4)
    if(left.getUint32(i,true)!==right.getUint32(i,true))return false;
  return true;
}
export function saveVM(vm,disks,files,config) {
  const parts=[null,null];
  let pending=[], len=0;
  function flush() {
    if(pending.length)parts.push(new Blob(pending));
    pending=[];len=0;
  }
  const bytes=vm.snapshotSaveTo((view,offset)=>{
    if(!offset)parts[1]=view.slice();
    else {
      pending.push(view.slice());len+=view.length;
      if(len>=8*1024*1024)flush();
    }
  });
  flush();
  const counts=[],copies=[];
  for(const id of [0,2]) {
    const layer=disks.layers[id],seen=new Map();
    const refs=new Uint8Array(layer.size*8),view=new DataView(refs.buffer);
    let at=0, buf=new Uint8Array(group*stride),used=0;
    for(const [index,value] of layer) {
      const key=pageKey(value),prior=seen.get(key);
      if(prior!==undefined&&equalPage(value,layer.get(prior))){
        view.setUint32(used,index,true);
        view.setUint32(used+4,prior,true);
        used+=8;
        continue;
      }
      seen.set(key,index);
      new DataView(buf.buffer).setUint32(at,index,true);
      buf.set(value,at+4);at+=stride;
      if(at===buf.length){parts.push(new Blob([buf]));at=0;}
    }
    if(at)parts.push(new Blob([buf.subarray(0,at)]));
    if(used)parts.push(new Blob([refs.subarray(0,used)]));
    counts.push(layer.size-used/8);
    copies.push(used/8);
  }
  // Only PC and translation flags, never compiled code or addresses in
  // the browser. The JIT reads the guest instructions anew on first use.
  const hot=vm.jitHot?.();
  const hints=hot && hot.length%9===0 ? Math.min(hintLimit, hot.length) : 0;
  if(hints && hot.length>hints){
    // JIT keys are sorted by guest address. Keep the whole address range
    // represented when a four-core run produces more keys than fit.
    const sample=new Uint8Array(hints);
    for(let i=0;i<hints/9;++i){
      const offset=9*Math.floor(i*(hot.length/9)/(hints/9));
      sample.set(hot.subarray(offset,offset+9),9*i);
    }
    parts.push(sample);
  }else if(hints)parts.push(hot);
  const header=new Uint8Array(headSize);
  const version=copies.some(Boolean)?'TAB3':'TAB2';
  header.set(new TextEncoder().encode(JSON.stringify({version,bytes,counts,copies,hints,config,base:fingerprint(files)})));
  parts[0]=header;
  return new Blob(parts,{type:'application/octet-stream'});
}
export function readConfig(file,read) {
  const first=read(file.slice(0,headSize));
  const {config,version}=JSON.parse(new TextDecoder().decode(first.subarray(0,first.indexOf(0))));
  if(!['TAB2','TAB3'].includes(version)||![1,2,4].includes(config?.cpus)||!Number.isSafeInteger(config?.epoch))throw Error('Invalid checkpoint configuration');
  return config;
}
export function restoreVM(vm,disks,files,file,read,onHints){
  const first=read(file.slice(0,headSize));
  const invalid=()=>{throw Error('Invalid or incompatible checkpoint. Choose a trusted Tabphone file.');};
  if(first.length!==headSize)invalid();
  const header=JSON.parse(new TextDecoder().decode(first.subarray(0,first.indexOf(0))));
  const {bytes,counts,hints=0,base,version,config}=header;
  // TAB2 stored every page. TAB3 stores unique pages followed by
  // (destination index, original index) pairs for each disk separately.
  const copies=version==='TAB2'?[0,0]:header.copies;
  const pair=a=>Array.isArray(a)&&a.length===2&&a.every(n=>Number.isSafeInteger(n)&&n>=0);
  if(!Number.isSafeInteger(hints)||hints<0||hints>hintLimit||hints%9||
    !['TAB2','TAB3'].includes(version)||!Number.isSafeInteger(bytes)||bytes<=0||
    !pair(counts)||!pair(copies)||counts[0]+copies[0]>3*2**18||
    counts[1]+copies[1]>Math.ceil(files[2].size/4096)||
    headSize+bytes+(counts[0]+counts[1])*stride+(copies[0]+copies[1])*8+hints!==file.size) invalid();
  if(JSON.stringify(base)!==JSON.stringify(fingerprint(files)))throw Error('The system files changed since this checkpoint. Remove the checkpoint for a cold boot.');
  let at=headSize+bytes;
  for(const id of [0,2]) {
    const size=id===0?3*2**30:files[2].size;
    for(let left=counts[id/2];left>0;left-=group) {
      const n=Math.min(group,left);
      const buf=read(file.slice(at,at+n*stride));
      if(buf.byteLength!==n*stride)invalid();
      const view=new DataView(buf.buffer,buf.byteOffset,buf.byteLength);
      for(let i=0;i<n;++i){
        const index=view.getUint32(i*stride,true);
        if(index*4096>=size||disks.layers[id].has(index))invalid();
        disks.layers[id].set(index,buf.subarray(i*stride+4,(i+1)*stride));
      }
      at+=buf.byteLength;
    }
    for(let left=copies[id/2];left>0;left-=65536) {
      const n=Math.min(65536,left);
      const buf=read(file.slice(at,at+8*n));
      if(buf.byteLength!==8*n)invalid();
      const view=new DataView(buf.buffer,buf.byteOffset,buf.byteLength);
      for(let i=0;i<8*n;i+=8){
        const index=view.getUint32(i,true),prior=view.getUint32(i+4,true);
        if(index*4096>=size||disks.layers[id].has(index)||!disks.layers[id].has(prior))invalid();
        disks.sharePage(id,index,prior);
      }
      at+=buf.byteLength;
    }
  }
  let cache,baseOffset=0;
  vm.snapshotRestoreStream(bytes,(out,pos)=>{
    if(!cache || pos+out.length>baseOffset+cache.byteLength){
      baseOffset=pos;
      cache=read(file.slice(headSize+pos,headSize+Math.min(bytes,pos+Math.max(out.length,8*1024*1024))));
    }
    out.set(cache.subarray(pos-baseOffset,pos-baseOffset+out.length));
  });
  if(hints&&onHints)onHints(read(file.slice(at,at+hints)));
  return config;
}
