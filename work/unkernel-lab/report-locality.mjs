// SPDX-License-Identifier: AGPL-3.0-only
// CPU time observations only. A seen block is neither proof of an intact
// translation nor a count of the number of times the guest executed it.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {analyze} from './report-timeline.mjs';

export function sampleLocality(rows,windows){
  let count=0,ticks=0;
  const groups=Object.create(null),all={};
  for(const {started,at,counts,locality} of rows){
    if(!windows.some(([a,b])=>started>=a&&at<=b))continue;
    count++;
    if(!locality)throw Error('Missing locality data');
    let expected=0,actual=0;
    for(const byTier of Object.values(counts))for(const [kind,n] of Object.entries(byTier))
      if(kind!=='kernel'&&kind!=='idle')expected+=n;
    for(const [name,vals] of Object.entries(locality)){
      if(!/^(SpringBoard|MobileTimer|backboardd|iconservicesage|Preferences|other) (leader|workers)$/.test(name))
        throw Error('Unknown task group');
      const dst=groups[name]??={};
      const {samples,compiled,decoded,noBlock,first,seenDecoded,compiledHere,compiledElsewhere,comparisons,cpuChanges}=vals;
      if(decoded!==noBlock+first+seenDecoded+compiledHere+compiledElsewhere||
        decoded+compiled>samples||cpuChanges>comparisons||comparisons>samples)throw Error('Invalid locality totals');
      for(const [key,n] of Object.entries(vals)){
        if(!Number.isSafeInteger(n)||n<0)throw Error('Invalid observation count');
        dst[key]=(dst[key]??0)+n;
        all[key]=(all[key]??0)+n;
      }
      actual+=samples;
    }
    if(actual!==expected)throw Error('User samples do not match');
    ticks+=actual;
  }
  if(!ticks||!count)throw Error('Empty user sample interval');
  return {intervals:windows.length,bins:count,all,groups};
}

export function localityReport(rows,trace,times){
  if(!times.locality||!times.inputsUnchanged||times.clockDivisor!==1||!times.motion||
    trace.boots?.length!==1||times.startupRetry)throw Error('Requires one uninterrupted locality run');
  const bootEnd=trace.actions.find(a=>a.control==='swipe')?.at;
  const start=trace.origin+times.motion.start+500;
  const transitions=analyze(trace,times).transitions;
  const span=(from,to,n)=>{
    const intervals=transitions.filter(t=>t.from===from&&t.to===to).map(t=>{
      const a=trace.actions[t.action].at;
      return [a,a+t.firstMatchingUpdateMs];
    });
    if(intervals.length!==n)throw Error('Incomplete '+from+' to '+to+' group');
    return sampleLocality(rows,intervals);
  };
  return {browser:times.browser,cpus:times.systemCPUs,hash:times.hashes['unkernel-system']??times.hashes.unkernel,
    notes:['Complete sampling bins only. A task leader has the same guest thread and process ID.',
      'A change of CPU compares consecutive observed user-mode samples of the same thread, including across interval boundaries.',
      'Block identity uses process and block address. History starts at boot and is bounded. An observed block can be replaced.',
      'compiledElsewhere means a decoded sample whose block was previously observed compiled only on other virtual CPUs.'],
    boot:sampleLocality(rows,[[trace.origin,bootEnd]]),
    cold:span('home','clock',1),reopen:span('home','stopwatch',4),swipe:span('stopwatch','home',5),
    drag:sampleLocality(rows,[[start,start+8000]])};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const read=f=>readFileSync(resolve(process.argv[2],f),'utf8');
  const rows=read('activity.jsonl').trim().split('\n').map(l=>JSON.parse(l));
  console.log(JSON.stringify(localityReport(rows,JSON.parse(read('timeline.json')),JSON.parse(read('times.json'))),null,2));
}
