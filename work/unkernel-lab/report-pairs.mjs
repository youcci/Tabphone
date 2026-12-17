// SPDX-License-Identifier: AGPL-3.0-only
// One class per decoded interpreter dispatch. A self-loop starts a new row.
// The JIT's compiled instructions and reference single steps are excluded.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {pairClasses} from './kw-counters.mjs';
import {analyzeCounters,windowCounters} from './report-kw.mjs';

export function pairSummary(windows){
  if(!windows.length||windows.some(w=>!w))throw Error('Missing complete counter interval');
  const width=pairClasses.length,totals=Array(width*(width+1)).fill(0);
  let dispatches=0,elapsedMs=0,absoluteDifference=0;
  const sum=values=>values.reduce((a,b)=>a+b,0);
  for(const {counts,elapsedMs:ms} of windows){
    if(counts.pairs?.length!==totals.length||!counts.pairs.every(n=>Number.isSafeInteger(n)&&n>=0))
      throw Error('Invalid operation pair data');
    const ops=sum(Object.values(counts.ops));
    const difference=Math.abs(ops-sum(counts.pairs));
    // A snapshot reads active counters in sequence across all virtual CPUs.
    // Require agreement within one part per thousand for every interval.
    if(!ops||difference>ops*.001)throw Error('Dispatch totals disagree');
    absoluteDifference+=difference;
    elapsedMs+=ms;
    dispatches+=ops;
    counts.pairs.forEach((v,i)=>totals[i]+=v);
  }
  const entries=sum(totals.slice(width**2)),matrix=totals.slice(0,width**2);
  const pairs=matrix.map((count,i)=>({first:pairClasses[Math.floor(i/width)],second:pairClasses[i%width],
    count,percentOfDispatches:+(100*count/dispatches).toFixed(3)})).sort((a,b)=>b.count-a.count);
  return {windows:windows.length,elapsedMs,dispatches,entries,adjacent:sum(matrix),absoluteDifference,top:pairs.slice(0,20)};
}

export function pairReport(rows,trace,times){
  if(times.engine!=='pairs'||times.startupRetry||!times.inputsUnchanged||times.clockDivisor!==1)
    throw Error('Requires one uninterrupted normal-clock pair profile');
  const {boot,gestures}=analyzeCounters(rows,trace,times);
  const group=(from,to,n)=>{
    const seq=gestures.filter(x=>x.from===from&&x.to===to);
    if(seq.length!==n)throw Error('Incomplete '+from+' to '+to+' group');
    return pairSummary(seq.map(t=>t.work));
  };
  const dragStart=trace.origin+times.motion.start+500;
  return {browser:times.browser,cpus:times.systemCPUs,hash:times.hashes['unkernel-system'],
    boot:pairSummary([boot]),cold:group('home','clock',1),reopen:group('home','stopwatch',4),
    swipe:group('stopwatch','home',5),
    drag:pairSummary([windowCounters(rows,dragStart,dragStart+8000,times.systemCPUs)])};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const read=f=>readFileSync(resolve(process.argv[2],f),'utf8');
  const rows=read('cpu.jsonl').trim().split('\n').map(l=>JSON.parse(l));
  console.log(JSON.stringify(pairReport(rows,JSON.parse(read('timeline.json')),JSON.parse(read('times.json'))),null,2));
}
