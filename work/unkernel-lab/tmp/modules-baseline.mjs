// SPDX-License-Identifier: AGPL-3.0-only
// One statistics row per CPU, plus a bounded fingerprint table shared by
// the workers. Fingerprints measure opportunities, never identify code.
const stride=16, base=16*stride*4, slots=1<<18;
export let shared;
let counts, table, cpu, limit, total=0;
const cache=new Map(),peers=new Map();

function remember(key,entry){
  if(!limit||entry.bytes.length>limit)return;
  if(cache.has(key)){total-=cache.get(key).bytes.length;cache.delete(key);}
  while(total+entry.bytes.length>limit||cache.size>=256){
    const first=cache.keys().next().value;
    total-=cache.get(first).bytes.length;cache.delete(first);
  }
  cache.set(key,entry);
  total+=entry.bytes.length;
}
function offer(peer,entry){
  // A CPU can sleep inside wasm. Never accumulate an unbounded inbox.
  if(peer.outstanding>=12)return;
  try{
    peer.port.postMessage(entry);
    peer.outstanding++;counts[7]++;
  }catch{counts[10]++;}
}
function listen(id,port){
  const peer={port,outstanding:0};
  peers.set(id,peer);
  port.onmessage=({data})=>{
    if(data===null){peer.outstanding--;return;}
    port.postMessage(null);
    const {key,bytes,module}=data;
    if(!(module instanceof WebAssembly.Module)||!(bytes instanceof Uint8Array)||bytes.length>limit)return;
    const existing=cache.get(key);
    if(existing)return;
    const entry={key,bytes,module,remote:true};
    remember(key,entry);
    counts[8]++;
    if(cpu===0)for(const [other,p] of peers)if(other!==id)offer(p,entry);
  };
  port.onmessageerror=()=>{counts[10]++;};
}
// Only the owning kernel worker and its dedicated CPU threads have these
// ports. No global broadcast channel, no persisted or networked code.
export function initWorker(w,init){
  if(!shared?.share){w.postMessage({...init,modules:shared});return;}
  const {port1,port2}=new MessageChannel();
  peers.get(init.cpu)?.port.close();
  listen(init.cpu,port1);
  w.postMessage({...init,modules:shared,jitPort:port2},[port2]);
}
export function monitor(state,id,port){
  shared=state;
  if(!state)return;
  cpu=id;
  limit=state.limit;
  counts=new Uint32Array(state.buffer,stride*4*id,stride);
  table=new BigUint64Array(state.buffer,base);
  if(port)listen(0,port);
}
export function beginModules(limit,share=false){
  monitor({buffer:new SharedArrayBuffer(base+8*slots),limit,share:share&&!!limit},0);
}
function equal(a,b){
  if(a.length!==b.length)return false;
  for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;
  return true;
}
export function compile(bytes){
  if(!counts)return new WebAssembly.Module(bytes);
  const t=performance.now();
  let a=2166136261,b=bytes.length;
  for(let i=0;i<bytes.length;i++){
    a=Math.imul(a^bytes[i],16777619);
    b=Math.imul(b^bytes[i],0x9e3779b1);
  }
  const key=(BigInt(a>>>0)<<32n)|BigInt(b>>>4)<<4n;
  const prev=Atomics.exchange(table,a&(slots-1),key|BigInt(cpu));
  const duplicate=!!prev&&prev>>4n===key>>4n;
  const other=duplicate&&Number(prev&15n)!==cpu;
  counts[0]++;counts[1]+=bytes.length;
  if(duplicate)counts[other?3:2]++;
  if(limit){
    const old=cache.get(key);
    if(old&&equal(old.bytes,bytes)){
      counts[4]++;
      if(old.remote)counts[9]++;
      cache.delete(key);cache.set(key,old);
      counts[5]+=Math.round((performance.now()-t)*1000);
      return old.module;
    }
  }
  const start=performance.now();
  counts[5]+=Math.round((start-t)*1000);
  const module=new WebAssembly.Module(bytes);
  counts[6]+=Math.round((performance.now()-start)*1000);
  if(limit&&bytes.length<=limit){
    const entry={key,bytes:bytes.slice(),module};
    remember(key,entry);
    if(other)for(const peer of peers.values())offer(peer,entry);
  }
  return module;
}
export function moduleStats(cpus){
  if(!shared)return;
  const names=['attempts','bytes','sameWorkerEstimate','otherWorkerEstimate','hits','lookupUs','compileUs','shared','received','remoteHits','cloneFailures'];
  const rows=new Uint32Array(shared.buffer,0,stride*cpus);
  return Object.fromEntries(names.map((name,i)=>{
    let n=0;
    for(let id=0;id<cpus;id++)n+=Atomics.load(rows,id*stride+i);
    return [name,n];
  }));
}
