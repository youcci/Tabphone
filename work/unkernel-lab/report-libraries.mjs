// SPDX-License-Identifier: AGPL-3.0-only
// Only count user-mode time samples received between input and recognition
// of the destination. The same bins and exclusions apply as in activity.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {analyze} from './report-timeline.mjs';
import {sampleWindow} from './report-activity.mjs';

// Use arrival at the page. A late picture can be followed by a quick
// batch of others, so keep the initial gap as well as inter-frame gaps.
export function largestPause(times,start,stop){
  if(!(stop>start))throw Error('Missing pause window');
  let prev=start,at=start,length=0;
  for(const time of [...times,stop]){
    if(time<start||time>stop)continue;
    if(time<prev)throw Error('Out of order pictures');
    if(time-prev>length){at=prev;length=time-prev;}
    prev=time;
  }
  return [at,at+length];
}

function pauseDetail(rows,times,start,end){
  const [a,b]=largestPause(times,start,end);
  const s=sampleWindow(rows,a,b);
  const detail={afterMs:Math.round(a-start),durationMs:Math.round(b-a)};
  if(!s)return detail;
  const user=Object.values(s.tiers).reduce((x,n)=>x+n,0)-(s.tiers.kernel??0)-(s.tiers.idle??0);
  return {...detail,ticks:s.ticks,active:s.active,largestBinMs:s.longestBinMs,
    counts:s.byProcess,...(user?sampleComponents(rows,[[a,b]]):{})};
}

export function sampleComponents(rows,windows){
  const totals=new Map();
  let sum=0,user=0;
  for(const {started,at,components,counts} of rows){
    const t=(started+at)/2;
    if(!windows.some(([a,b])=>t>=a&&t<b))continue;
    for(const kinds of Object.values(counts))for(const [kind,n] of Object.entries(kinds))
      if(kind!=='kernel'&&kind!=='idle')user+=n;
    for(const [name,vals] of Object.entries(components??{})){
      if(!totals.has(name))totals.set(name,{});
      const dst=totals.get(name);
      for(const [k,v] of Object.entries(vals)){
        if(!Number.isSafeInteger(v)||v<0)throw Error('Unexpected count');
        dst[k]=(dst[k]??0)+v;
      }
      sum+=vals.total;
    }
  }
  if(!sum||sum!==user)throw Error('Missing component samples');
  return {user,intervals:windows.length,components:[...totals].map(([name,v])=>
    ({name,...v,percent:+(100*v.total/user).toFixed(2)})).sort((a,b)=>b.total-a.total)};
}

export function libraryReport(rows,trace,times){
  if(!times.libraries||!times.inputsUnchanged)throw Error('No matching library diagnostic');
  const components={boot:[[trace.origin,trace.actions.find(a=>a.control==='swipe').at]]};
  const pauses=[];
  for(const {motion,rate} of times.sweepRuns??[times]){
    if(!motion)continue;
    const start=trace.origin+motion.start+500;
    (components[rate===undefined?'drag':'drag Hz '+rate]??=[]).push([start,start+8000]);
    const pictures=trace.frames.filter(f=>f.moved===true).map(f=>f.received);
    pauses.push({action:'continuous drag',rate,...pauseDetail(rows,pictures,start,start+8000)});
  }
  for(const t of analyze(trace,times).transitions){
    const start=trace.actions[t.action].at;
    const label=t.from+' to '+t.to;
    (components[label]??=[]).push([start,start+t.firstMatchingUpdateMs]);
    // Measure through the exact final frame, before rounding to 0.01 ms.
    const pictures=trace.frames.slice(trace.actions[t.action].frame,trace.actions[t.action].frame+t.updates).map(f=>f.received);
    pauses.push({action:label,index:t.action,...pauseDetail(rows,pictures,start,pictures.at(-1))});
  }
  return {note:'User-mode time samples from all virtual CPUs, including concurrent services. Attribution uses selected executable segments. Percentages exclude idle and kernel samples.',
    pauses,groups:Object.fromEntries(Object.entries(components).map(([k,windows])=>[k,sampleComponents(rows,windows)]))};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const read=file=>readFileSync(resolve(process.argv[2],file),'utf8');
  console.log(JSON.stringify(libraryReport(read('activity.jsonl').trim().split('\n').map(l=>JSON.parse(l)),
    JSON.parse(read('timeline.json')),JSON.parse(read('times.json'))),null,2));
}
