// A checkpoint contains private live guest memory. Use only locally.
// The header describes the three unchanged file dependencies, followed by
// Vetro's compressed stream, two disks’ dirty 4K pages and optional JIT hints.
const hintLimit=9*131072;
const headSize=4096, stride=4100, group=512;
const fingerprint=files=>files.map(f=>[f.name,f.size,f.lastModified]);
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
  const counts=[];
  for(const id of [0,2]) {
    const layer=disks.layers[id];counts.push(layer.size);
    let at=0, buf=new Uint8Array(group*stride);
    for(const [index,value] of layer) {
      new DataView(buf.buffer).setUint32(at,index,true);
      buf.set(value,at+4);at+=stride;
      if(at===buf.length){parts.push(new Blob([buf]));at=0;}
    }
    if(at)parts.push(new Blob([buf.subarray(0,at)]));
  }
  // Only PC and translation flags, never compiled code or addresses in
  // the browser. The JIT reads the guest instructions anew on first use.
  const hot=vm.jitHot?.();
  const hints=hot && hot.length%9===0 ? Math.min(hintLimit, hot.length) : 0;
  if(hints)parts.push(hot.subarray(0,hints));
  const header=new Uint8Array(headSize);
  header.set(new TextEncoder().encode(JSON.stringify({version:'TAB2',bytes,counts,hints,config,base:fingerprint(files)})));
  parts[0]=header;
  return new Blob(parts,{type:'application/octet-stream'});
}
export function readConfig(file,read) {
  const first=read(file.slice(0,headSize));
  const {config,version}=JSON.parse(new TextDecoder().decode(first.subarray(0,first.indexOf(0))));
  if(version!=='TAB2'||![1,2,4].includes(config?.cpus)||!Number.isSafeInteger(config?.epoch))throw Error('Invalid checkpoint configuration');
  return config;
}
export function restoreVM(vm,disks,files,file,read,onHints){
  const first=read(file.slice(0,headSize));
  const invalid=()=>{throw Error('Invalid or incompatible checkpoint. Choose a trusted Tabphone file.');};
  if(first.length!==headSize)invalid();
  const header=JSON.parse(new TextDecoder().decode(first.subarray(0,first.indexOf(0))));
  const {bytes,counts,hints=0,base,version,config}=header;
  if(!Number.isSafeInteger(hints)||hints<0||hints>hintLimit||hints%9||
    version!=='TAB2'||!Number.isSafeInteger(bytes)||bytes<=0||!Array.isArray(counts)||counts.length!==2||
    !counts.every(n=>Number.isSafeInteger(n)&&n>=0)||headSize+bytes+(counts[0]+counts[1])*stride+hints!==file.size) invalid();
  if(JSON.stringify(base)!==JSON.stringify(fingerprint(files)))throw Error('The system files changed since this checkpoint. Remove the checkpoint for a cold boot.');
  let at=headSize+bytes;
  for(const id of [0,2]) {
    const size=id===0?3*2**30:files[2].size;
    for(let left=counts[id/2];left>0;left-=group) {
      const n=Math.min(group,left);
      const buf=read(file.slice(at,at+n*stride)), view=new DataView(buf.buffer);
      for(let i=0;i<n;++i){
        const index=view.getUint32(i*stride,true);
        if(index*4096>=size)invalid();
        disks.layers[id].set(index,buf.subarray(i*stride+4,(i+1)*stride));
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
