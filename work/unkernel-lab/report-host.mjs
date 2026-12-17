// SPDX-License-Identifier: AGPL-3.0-only
// Fold complete samples over equivalent actions. Counts include background
// processes and idle workers. Do not equate sample share to active CPU time.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const group=label=>{
  if(/^warmClock\d+$/.test(label))return 'reopenClock';
  if(/^(?:return|warmReturn\d+|clockHome\d+)$/.test(label))return 'stopwatchToHome';
  if(/^(?:settingsHome|backHome\d+)$/.test(label))return 'settingsToHome';
  return label;
};

export function hostReport(rows,options){
  if(!options.hostProfile||!options.inputsUnchanged||!rows.length)throw Error('Missing host profile');
  const byGroup=new Map(),seen=new Set();
  for(const {label,all,intervalUs,main,secondary} of rows){
    if(seen.has(label)||!all.hits||all.workers!==options.systemCPUs||
       main.workers!==1||secondary.workers!==all.workers-1||main.hits+secondary.hits!==all.hits||
       Object.values(all.leaves).reduce((a,b)=>a+b,0)!==all.hits||intervalUs!==rows[0].intervalUs)
      throw Error('Inconsistent worker samples for '+label);
    seen.add(label);
    const key=group(label);
    if(!byGroup.has(key))byGroup.set(key,{actions:[],hits:0,workerMs:0,leaves:new Map()});
    const g=byGroup.get(key);
    g.actions.push(label);
    g.hits+=all.hits;
    g.workerMs+=all.ms;
    for(const [name,n] of Object.entries(all.leaves))g.leaves.set(name,(g.leaves.get(name)||0)+n);
  }
  return {engine:options.engine,sha256:options.hashes['unkernel-system'],browser:options.browser,
    workers:options.systemCPUs,intervalUs:rows[0].intervalUs,
    note:'Leaf hits from all dedicated workers, including background work and waits. Boot covers a short window. Unnamed Wasm functions may include generated code. Percentages are shares of samples.',
    groups:Object.fromEntries([...byGroup].map(([key,{actions,workerMs,hits,leaves}])=>[key,
      {actions,workerMs,hits,leaves:[...leaves].sort((a,b)=>b[1]-a[1]).map(([name,n])=>
        ({name,hits:n,percent:+(100*n/hits).toFixed(2)}))}]))};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const read=file=>readFileSync(resolve(process.argv[2],file),'utf8');
  const rows=read('host.jsonl').trim().split('\n').map(l=>JSON.parse(l));
  console.log(JSON.stringify(hostReport(rows,JSON.parse(read('times.json'))),null,2));
}
