// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {analyze} from './report-timeline.mjs';
import {largestPause} from './report-libraries.mjs';

const keys=['samples','compiled','decoded','untracked','first','same','foreignOnly','shared',
  'previousJit','foreignJitOnly','localJit','evicted'];
function add(dst,row){
  for(const key of keys){
    const n=row[key];
    if(!Number.isSafeInteger(n)||n<0)throw Error('Missing leader counter');
    dst[key]=(dst[key]??0)+n;
  }
}
export function summarize(rows,windows){
  const all={},totals=Object.create(null),home=Object.create(null);
  let ms=0,bin=0;
  for(const {started,at,counts,leaders,components} of rows){
    if(!windows.some(([a,b])=>started>=a&&at<=b))continue;
    if(!leaders||!counts||!(at>started))throw Error('Missing role interval');
    ms+=at-started;bin=Math.max(bin,at-started);
    const observed=Object.create(null);
    let expected=0,actual=0,homeN=0;
    for(const t of Object.values(counts))for(const [kind,n] of Object.entries(t))
      if(kind!=='kernel'&&kind!=='idle')expected+=n;
    for(const [role,groups] of Object.entries(leaders)){
      if(!/^(other|(home|display|clock|icons|settings) (main|workers))$/.test(role))
        throw Error('Invalid role');
      for(const [key,c] of Object.entries(groups)){
        const {samples,compiled,decoded,untracked,first,same,shared,foreignOnly,previousJit,foreignJitOnly,localJit}=c;
        if(samples<compiled+decoded||decoded!==untracked+first+same+shared+foreignOnly||
          previousJit>same+shared+foreignOnly||foreignJitOnly+localJit>previousJit)
          throw Error('Inconsistent role counters');
        add(all,c);add(totals[role]??={},c);
        if(role==='home main')add(home[key]??={},c);
        if(role.startsWith('home '))homeN+=samples;
        actual+=samples;
        observed[key]=(observed[key]??0)+samples;
      }
    }
    const sb=counts.SpringBoard??{};
    const s=Object.entries(sb).reduce((a,[k,n])=>a+(['kernel','idle'].includes(k)?0:n),0);
    if(actual!==expected||s!==homeN||Object.entries(observed).some(([k,n])=>components?.[k]?.total!==n))
      throw Error('Inconsistent CPU sample totals');
  }
  if(!all.samples)throw Error('No complete CPU sample bins');
  return {windows:windows.length,coveredMs:Math.round(ms),largestBinMs:Math.round(bin),all,totals,
    homeMain:Object.entries(home).map(([name,c])=>({name,...c})).sort((a,b)=>b.samples-a.samples)};
}

export function leaderReport(rows,trace,times){
  if(!times.leaders||!times.libraries||!times.inputsUnchanged||times.clockDivisor!==1||
      !times.motion||times.sweep||trace.boots?.length!==1||times.startupRetry)
    throw Error('Requires one uninterrupted timing profile');
  const {transitions}=analyze(trace,times);
  function group(from,to,n){
    const intervals=transitions.filter(t=>t.from===from&&t.to===to).map(t=>{
      const a=trace.actions[t.action];
      return [a.at,trace.frames[a.frame+t.updates-1].received];
    });
    if(intervals.length!==n)throw Error('Unexpected screen transition count');
    return summarize(rows,intervals);
  }
  const start=trace.origin+times.motion.start+500,stop=start+8000;
  const pictures=trace.frames.filter(f=>f.moved===true).map(f=>f.received);
  const [a,b]=largestPause(pictures,start,stop);
  return {browser:times.browser,cpus:times.systemCPUs,jitBudget:times.jitBudget,
    notes:['Aggregate user-mode time samples in complete bins only. Main means a thread with the process ID.',
      'History uses shared cache file and offset. A prior time sample at the same offset does not establish a cache hit.',
      'Decoded samples are split into untracked, first seen, same process only, other process only (foreignOnly) and both (shared).',
      'previousJit counts decoded samples seen compiled earlier. foreignJitOnly counts those seen compiled exclusively in other processes. localJit counts those seen compiled on this CPU in this process.',
      'Counts include concurrent processes and sampling overhead. No instruction bytes or file offsets are logged.'],
    boot:summarize(rows,[[trace.origin,trace.actions.find(a=>a.control==='swipe').at]]),
    cold:group('home','clock',1),reopen:group('home','stopwatch',4),swipe:group('stopwatch','home',5),
    drag:summarize(rows,[[start,stop]]),longestDragGap:{durationMs:Math.round(b-a),...summarize(rows,[[a,b]])}};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const read=f=>readFileSync(resolve(process.argv[2],f),'utf8');
  const rows=read('activity.jsonl').trim().split('\n').map(l=>JSON.parse(l));
  console.log(JSON.stringify(leaderReport(rows,JSON.parse(read('timeline.json')),JSON.parse(read('times.json'))),null,2));
}
