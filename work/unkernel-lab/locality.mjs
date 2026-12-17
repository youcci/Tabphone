// SPDX-License-Identifier: AGPL-3.0-only
// Only aggregate counts leave the worker. Numeric task and block keys
// expire with this in-memory profile. A sampled CPU change is not a trace
// of every scheduling decision, and a prior sample is not a cache hit.
const names=new Set(['SpringBoard','backboardd','MobileTimer','Preferences','iconservicesage']);
export function localityTracker(maxBlocks=131072,maxThreads=16384){
  const blocks=new Map(),threads=new Map();
  let interval=Object.create(null);
  function observe(comm,task,processId,cpu,kind,block){
    if(!Number.isInteger(cpu)||cpu<0||cpu>30)throw Error('Invalid virtual CPU number');
    const group=names.has(comm)?comm:'other';
    const name=group+(task&&task===processId?' leader':' workers');
    const c=interval[name]??={samples:0,compiled:0,decoded:0,noBlock:0,first:0,
      seenDecoded:0,compiledHere:0,compiledElsewhere:0,comparisons:0,cpuChanges:0,evictions:0};
    c.samples++;
    if(task&&processId){
      const key=BigInt(processId)<<32n|BigInt(task);
      const old=threads.get(key);
      if(old!==undefined){
        c.comparisons++;
        if(cpu!==old)c.cpuChanges++;
      }else if(threads.size>=maxThreads)threads.delete(threads.keys().next().value);
      threads.set(key,cpu);
    }
    if(kind!=='decoded'&&kind!=='compiled')return;
    c[kind]++;
    if(!block||!processId){
      if(kind==='decoded')c.noBlock++;
      return;
    }
    const key=BigInt(processId)<<64n|block;
    const mask=blocks.get(key),bit=1<<cpu;
    if(kind==='decoded'){
      if(mask===undefined)c.first++;
      else if(mask&bit)c.compiledHere++;
      else if(mask)c.compiledElsewhere++;
      else c.seenDecoded++;
    }
    if(mask===undefined&&blocks.size>=maxBlocks){
      blocks.delete(blocks.keys().next().value);
      c.evictions++;
    }
    blocks.set(key,(mask??0)|(kind==='compiled'?bit:0));
  }
  function take(){
    const snapshot=interval;
    interval=Object.create(null);
    return snapshot;
  }
  return {observe,take};
}
export const locality=localityTracker();

// A miss may follow an earlier request for the same numeric surface even
// when requests alternate between different buffers. The history does not
// observe CPU writes. It cannot certify that any two frames are identical.
export function observeReuse(display,count,limit=64){
  const recent=new Map(),{commit,present}=display;
  Object.assign(count,{afterHardware:0,afterMiss:0,afterCommit:0,unseen:0});
  function remember(id,event){
    recent.delete(id);
    recent.set(id,event);
    if(recent.size>limit)recent.delete(recent.keys().next().value);
  }
  display.commit=function(writes,staged){
    const value=commit.call(this,writes,staged);
    for(const id of writes.keys())remember(id,'afterCommit');
    return value;
  };
  display.present=function(id){
    const value=present.call(this,id);
    if(!id)recent.clear();
    else{
      if(!value)count[recent.get(id)??'unseen']++;
      remember(id,value?'afterHardware':'afterMiss');
    }
    return value;
  };
}
