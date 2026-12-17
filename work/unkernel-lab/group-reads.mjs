// SPDX-License-Identifier: AGPL-3.0-only
// Fold the immutable file slices requested by one kwblk dispatch into a
// bounded Blob. The existing parallel reader owns ordering, page overlays,
// request lifetime, guest copies and the cache. Never retain guest views.
export function groupedDisk(file,read,stats){
  const limit=4*1024*1024;
  let queue=[];
  function flush(){
    const pending=queue;
    queue=[];
    for(let i=0;i<pending.length;){
      let end=i,bytes=0;
      while(end<pending.length&&bytes+pending[end].length<=limit){
        bytes+=pending[end].length;
        end++;
      }
      const items=pending.slice(i,end);
      i=end;
      try{
        const parts=items.map(x=>file.slice(x.start,x.start+x.length));
        if(parts.some((b,i)=>b.size!==items[i].length))throw Error('Short grouped file slice');
        const joined=read(parts.length===1?parts[0]:new Blob(parts));
        if(!(joined instanceof Uint8Array)||joined.byteLength!==bytes)throw Error('Short grouped file read');
        stats.groups=(stats.groups??0)+1;
        stats.groupedSlices=(stats.groupedSlices??0)+items.length;
        stats.maxGroupBytes=Math.max(stats.maxGroupBytes??0,bytes);
        stats.maxGroupSlices=Math.max(stats.maxGroupSlices??0,items.length);
        let p=0;
        // Split each range into its own ArrayBuffer to preserve the LRU
        // memory bound even when only one range is still cached.
        for(const x of items){
          const whole=items.length===1&&!joined.byteOffset&&joined.buffer.byteLength===bytes;
          x.resolve(whole?joined.buffer:joined.slice(p,p+x.length).buffer);
          p+=x.length;
        }
      }catch(error){for(const x of items)x.reject(error);}
    }
  }
  return {size:file.size,slice(start,end){
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||
       end>file.size||end-start>limit)throw Error('Invalid grouped file range');
    return {arrayBuffer:()=>new Promise((resolve,reject)=>{
      if(!queue.length)queueMicrotask(flush);
      queue.push({start,length:end-start,resolve,reject});
    })};
  }};
}
