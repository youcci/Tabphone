// SPDX-License-Identifier: AGPL-3.0-only
// Full sample intervals inside each action. Measurements include concurrent
// guest processes. Never attribute all of the CPU work to the foreground app.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {analyze} from './report-timeline.mjs';

function delta(b,a){
  if(typeof b==='number')return b-(a??0);
  if(Array.isArray(b))return b.map((val,i)=>delta(val,a?.[i]));
  return Object.fromEntries(Object.entries(b).map(([k,v])=>[k,delta(v,a?.[k])]));
}
export function windowCounters(rows,start,end,cpus){
  const samples=rows.filter(s=>s.at>=start&&s.at<=end&&s.cpu.cpus===cpus);
  if(samples.length<2)return null;
  const a=samples[0],b=samples.at(-1),counts=delta(b.cpu,a.cpu);
  delete counts.cpus;
  const elapsedMs=b.at-a.at;
  if(elapsedMs<=0||counts.retired<=0||counts.compiledInsns<0||counts.regions.compiles<0)
    throw Error('Counter reset or non-monotonic interval');
  return {samples:samples.length,elapsedMs:Math.round(elapsedMs),
    missedStartMs:Math.round(a.at-start),missedEndMs:Math.round(end-b.at),
    jitPercent:+(100*counts.compiledInsns/counts.retired).toFixed(2),
    guestMips:+(counts.retired/elapsedMs/1000).toFixed(2),counts};
}
export function analyzeCounters(rows,trace,times){
  const measure=(s,e)=>windowCounters(rows,s,e,times.systemCPUs);
  const unlock=trace.actions.find(a=>a.control==='swipe');
  if(!unlock)throw Error('Missing unlock');
  const boot=measure(trace.origin,unlock.at);
  if(!boot)throw Error('Incomplete boot counters');
  const gestures=analyze(trace,times).transitions.map(t=>{
    const at=trace.actions[t.action].at;
    return {action:t.action,from:t.from,to:t.to,control:t.control,
      durationMs:t.firstMatchingUpdateMs,work:measure(at,at+t.firstMatchingUpdateMs)};
  });
  return {boot,gestures};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const load=f=>readFileSync(resolve(process.argv[2],f),'utf8');
  const rows=load('cpu.jsonl').trim().split('\n').map(s=>JSON.parse(s));
  console.log(JSON.stringify(analyzeCounters(rows,JSON.parse(load('timeline.json')),JSON.parse(load('times.json'))),null,2));
}
