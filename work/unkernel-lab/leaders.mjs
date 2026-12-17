// SPDX-License-Identifier: AGPL-3.0-only
// Time samples alone cannot prove a code-cache hit. Use file-backed
// shared code only, so equal virtual addresses in unrelated apps do not
// count as reuse. File keys and process IDs never leave the worker.
import {component} from './activity.mjs';
const roles=new Map([['SpringBoard','home'],['backboardd','display'],['MobileTimer','clock'],
  ['Preferences','settings'],['iconservicesage','icons']]);

// Two bits distinguish no prior compiled observation, other process
// only, same process on other CPUs, and same process on this CPU.
function reason(c,detail,history){
  if(!Number.isSafeInteger(detail)||detail<=0||detail>0xffffffff)throw Error('Missing JIT sample');
  const key=detail*4+history;
  const histogram=c.reasons??=Object.create(null);
  histogram[key]=(histogram[key]??0)+1;
}

export function trackLeaders(limit=262144){
  if(!Number.isSafeInteger(limit)||limit<1)throw Error('Invalid sampling limit');
  const recent=new Map();
  let interval=Object.create(null);
  function observe(index,path,off,kind,comm,tid,pid,cpu,detail){
    if(!Number.isInteger(cpu)||cpu<0||cpu>30)throw Error('Invalid CPU index');
    const role=roles.get(comm)??'other',leader=pid!==0&&tid===pid;
    const group=role==='other'?'other':role+(leader?' main':' workers');
    const name=component(index,path,off);
    const byName=interval[group]??=Object.create(null);
    const c=byName[name]??={samples:0,compiled:0,decoded:0,untracked:0,first:0,
      same:0,foreignOnly:0,shared:0,previousJit:0,foreignJitOnly:0,localJit:0,evicted:0};
    c.samples++;
    if(kind!=='decoded'&&kind!=='compiled')return;
    c[kind]++;
    const tracking=detail!==undefined&&group==='home main'&&kind==='decoded';
    if(!pid||name==='other'||name==='Carryseed'){
      if(tracking)reason(c,detail,0);
      if(kind==='decoded')c.untracked++;
      return;
    }
    const key=path+'\0'+off;
    const prev=recent.get(key);
    const bit=1<<cpu;
    if(kind==='decoded'){
      if(tracking)reason(c,detail,!prev?.compiled?0:!prev.seen.get(pid)?1:prev.seen.get(pid)&bit?3:2);
      if(!prev)c.first++;
      else{
        if(!prev.seen.has(pid))c.foreignOnly++;
        else if(prev.seen.size>1)c.shared++;
        else c.same++;
        if(prev.compiled){
          c.previousJit++;
          if(!prev.seen.get(pid))c.foreignJitOnly++;
          if(prev.seen.get(pid)&bit)c.localJit++;
        }
      }
    }
    if(!prev&&recent.size>=limit){
      recent.delete(recent.keys().next().value);
      c.evicted++;
    }
    const item=prev??{seen:new Map(),compiled:false};
    if(kind==='compiled')item.compiled=true;
    item.seen.set(pid,(item.seen.get(pid)??0)|(kind==='compiled'?bit:0));
    if(!prev)recent.set(key,item);
  }
  function take(){
    const old=interval;
    interval=Object.create(null);
    return old;
  }
  return {observe,take};
}
export const leaders=trackLeaders();
