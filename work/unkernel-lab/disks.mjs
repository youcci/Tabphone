// SPDX-License-Identifier: AGPL-3.0-only
// Identity is intentionally unique to a live File + private overlay. A
// memory snapshot can only use the exact same three block devices.
export function block(disks,id,size){
  const name=['scratch','rootfs','data'][id];
  const identity=crypto.randomUUID();
  let gen=0,sealed=true;
  const io=write=>(offset,views)=>{
    if(write&&sealed){gen++;sealed=false;}
    for(const view of views){
      disks.transfer(id,offset,view,write);
      offset+=view.byteLength;
    }
  };
  const snapshotState=()=>({name,identity,gen});
  return {size,readOnly:id===1,read:io(false),write:io(true),close(){},
    snapshotState,snapshotSeal(){
      sealed=true;
      return {state:snapshotState(),done:Promise.resolve()};
    }};
}

// Keep random slices small. For a sustained sequential run, fetch up to
// eight chunks at once. Only immutable file bytes enter this cache.
// Overlay resolution and partial writes stay inside LocalDisks.transfer.
export function readAhead(disks,stats){
  const chunk=128*1024;
  const next=new Map();
  const original=disks.base.bind(disks);
  disks.base=(id,pos)=>{
    const index=Math.floor(pos/chunk),key=index*4+id;
    if(disks.lastKey!==key&&!disks.cache.has(key)){
      const length=next.get(key)||1;
      next.delete(key);
      const n=Math.min(length,Math.ceil(disks.files[id].size/chunk)-index);
      let count=1;
      while(count<n&&!disks.cache.has(key+count*4))count++;
      if(next.size>=64)next.delete(next.keys().next().value);
      next.set(key+4*count,Math.min(8,length*2));
      if(count>1){
        const offset=index*chunk;
        const bytes=disks.read(disks.files[id].slice(offset,offset+count*chunk));
        disks.bytesRead+=bytes.length;
        stats.prefetched=(stats.prefetched||0)+count-1;
        for(let i=0;i<count;i++){
          if(disks.cache.size>=disks.cacheBlocks)disks.cache.delete(disks.cache.keys().next().value);
          // Keep the memory bound in bytes even after partial LRU eviction.
          disks.cache.set(key+i*4,bytes.slice(i*chunk,(i+1)*chunk));
        }
      }
    }
    return original(id,pos);
  };
}

// kwblk allows independent file reads to finish out of order. Resolve
// overlay pages at issue time. Keep a strong reference to each immutable
// source chunk until its readers have finished, independent of LRU eviction.
export function parallelReads(device,disks,id,stats,ahead=true){
  if(id!==1&&id!==2)throw Error('Expected file-backed disk');
  const file=disks.files[id],sync=device.read;
  const chunk=128*1024,page=4096,requests=new Map(),next=new Map();
  const key=i=>i*4+id;
  let active=0;
  function cached(i){
    const k=key(i);
    return disks.lastKey===k?disks.lastBlock:disks.cache.get(k);
  }
  function load(index){
    const ready=cached(index);
    if(ready)return ready;
    const existing=requests.get(index);
    if(existing){
      stats.joined=(stats.joined||0)+1;
      return existing.then(chunks=>chunks.get(index));
    }
    const length=ahead?next.get(index)||1:1;
    next.delete(index);
    const start=index*chunk;
    let count=1;
    while(count<length&&start+count*chunk<file.size&&!cached(index+count)&&!requests.has(index+count))count++;
    if(ahead){
      if(next.size>=64)next.delete(next.keys().next().value);
      next.set(index+count,Math.min(8,length*2));
    }
    const end=Math.min(start+count*chunk,file.size),at=performance.now();
    active++;
    stats.parallelReads=(stats.parallelReads||0)+1;
    stats.concurrentMax=Math.max(stats.concurrentMax||0,active);
    const done=Promise.resolve().then(()=>file.slice(start,end).arrayBuffer()).then(buf=>{
      if(buf.byteLength!==end-start)throw Error('Short local file read');
      const blocks=new Map(),bytes=new Uint8Array(buf);
      disks.bytesRead+=bytes.length;
      stats.parallelPrefetch=(stats.parallelPrefetch||0)+count-1;
      for(let j=0;j<count;j++){
        const k=key(index+j),part=count===1?bytes:bytes.slice(j*chunk,(j+1)*chunk);
        blocks.set(index+j,part);
        if(disks.cache.has(k))continue;
        if(disks.cache.size>=disks.cacheBlocks)disks.cache.delete(disks.cache.keys().next().value);
        disks.cache.set(k,part);
      }
      return blocks;
    }).finally(()=>{
      active--;
      for(let j=0;j<count;j++)requests.delete(index+j);
      stats.parallelMs=(stats.parallelMs||0)+performance.now()-at;
    });
    for(let j=0;j<count;j++)requests.set(index+j,done);
    return done.then(chunks=>chunks.get(index));
  }
  device.read=(offset,views)=>{
    const end=offset+views.reduce((n,v)=>n+v.byteLength,0);
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(end)||end>file.size)
      throw Error('Invalid local disk range');
    if(end===offset)return;
    const first=Math.floor(offset/chunk),last=Math.floor((end-1)/chunk);
    // Bound file reads to 32 simultaneous requests per disk. Disk writes,
    // cache hits and reads containing private pages keep the ordinary path.
    if(last-first+1+active>32||first===last&&cached(first))return sync(offset,views);
    if(disks.layers[id].size){
      for(let i=Math.floor(offset/page);i*page<end;i++)
        if(disks.layers[id].has(i))return sync(offset,views);
    }
    const reads=[];
    for(let i=first;i<=last;i++)reads.push(load(i));
    // Write guest views only after every read has succeeded. No callback
    // touches them after the promise resolves or rejects.
    return Promise.all(reads).then(blocks=>{
      let p=offset;
      for(const dst of views){
        for(let i=0;i<dst.length;){
          const pos=p%chunk,n=Math.min(chunk-pos,dst.length-i);
          dst.set(blocks[Math.floor(p/chunk)-first].subarray(pos,pos+n),i);
          i+=n;p+=n;
        }
      }
    });
  };
}
