// The guest may write much more than fits beside its RAM in a wasm32 heap.
// Disk 0 = scratch swap, 1 = read-only root, 2 = private data overlay.
const page=4096, chunk=128*1024;
export class LocalDisks {
  constructor(files=[], read=null, cacheBlocks=1024){
    this.files=files;
    this.read=read;
    this.layers=[new Map(),new Map(),new Map()];
    this.cache=new Map();
    this.cacheBlocks=cacheBlocks;
    this.lastKey=-1;
    this.shared=new WeakSet();
    this.bytesRead=0;
    this.onWrite=null;
  }
  get dirty(){return this.layers[2].size*page;}
  base(id,pos) {
    const index=Math.floor(pos/chunk), key=index*4+id;
    // Consecutive pages in a file slice share the lookup. Refresh its
    // position on a later visit so streaming reads do not expel hot code.
    let block=this.lastKey===key?this.lastBlock:this.cache.get(key);
    if (!block){
      const offset=index*chunk;
      block=this.read(this.files[id].slice(offset,offset+chunk));
      this.bytesRead+=block.length;
      if(this.cache.size>=this.cacheBlocks)this.cache.delete(this.cache.keys().next().value);
      this.cache.set(key,block);
    }else if(this.lastKey!==key){
      this.cache.delete(key);
      this.cache.set(key,block);
    }
    this.lastKey=key;this.lastBlock=block;
    const start=pos%chunk;
    return block.subarray(start,start+page);
  }
  // Only checkpoint restore can share backing storage. Protect the
  // original page too. Any later write gets its own private array.
  sharePage(id,index,prior){
    const map=this.layers[id], value=map.get(prior);
    this.shared.add(value);
    map.set(index,value);
  }
  transfer(id,pos,bytes,write){
    const map=this.layers[id];
    if(!map || (write&&id===1) || !Number.isSafeInteger(pos) || pos<0 ||
      pos+bytes.length>(id?this.files[id].size:3*2**30)) throw Error('Invalid disk transfer');
    for(let i=0;i<bytes.length;){
      const index=Math.floor(pos/page), off=pos%page, n=Math.min(page-off,bytes.length-i);
      let value=map.get(index);
      if(write){
        if(!value) {
          value=new Uint8Array(page);
          if(id && n<page)value.set(this.base(id,pos-off));
          map.set(index,value);
        }else if(this.shared.has(value)){
          value=n===page?new Uint8Array(page):value.slice();
          map.set(index,value);
        }
        value.set(bytes.subarray(i,i+n),off);
        if(this.onWrite)this.onWrite(id,index);
      }else if(value)bytes.set(value.subarray(off,off+n),i);
      else if(id)bytes.set(this.base(id,pos-off).subarray(off,off+n),i);
      else bytes.fill(0,i,i+n);
      i+=n;pos+=n;
    }
  }
}
export function pageDisk(memory, disks=new LocalDisks()){
  const io=(id,at,ptr,len,write)=>disks.transfer(id,Number(at),new Uint8Array(memory().buffer,ptr>>>0,len),write);
  return {
    page_read:(id,at,ptr,len)=>io(id,at,ptr,len,false),
    page_write:(id,at,ptr,len)=>io(id,at,ptr,len,true),
  };
}
