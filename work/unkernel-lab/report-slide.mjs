// SPDX-License-Identifier: AGPL-3.0-only
// Whole-machine counter deltas for full samples inside recognized actions.
// The SDK counts missing ops from both temporary and tenured storage.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {analyzeCounters,windowCounters} from './report-kw.mjs';

export function decodeSummary(windows){
  if(!windows.length||windows.some(w=>!w))throw Error('Missing complete counter interval');
  const sums={elapsedMs:0,retired:0,compiledInsns:0,slow:0,walkX:0,revalidated:0,decoded:0,gone:0,changed:0,host:0,evict:0,empty:0,
    nurseryResets:0,tenEvicted:0,compiles:0};
  for(const {elapsedMs,counts} of windows){
    const row={...counts,...counts.decode,elapsedMs,compiles:counts.regions.compiles};
    for(const key in sums){
      if(!Number.isSafeInteger(row[key])||row[key]<0)throw Error('Invalid counter '+key);
      sums[key]+=row[key];
    }
  }
  const {decoded,retired,gone,changed,host,evict,empty,compiledInsns}=sums;
  // Counters on running CPUs are read in sequence.
  if(!retired||!decoded||Math.abs(decoded-gone-changed-host-evict-empty)>decoded*.001)
    throw Error('Decode counters disagree');
  const perMillion=Object.fromEntries(['decoded','gone','evict','compiles','slow','walkX','revalidated'].map(
    k=>[k,+(1e6*sums[k]/retired).toFixed(2)]));
  return {windows:windows.length,...sums,perMillion,
    jitPercent:+(100*compiledInsns/retired).toFixed(2),gonePercent:+(100*gone/decoded).toFixed(2)};
}

export function decodeReport(rows,trace,times){
  if(!['stats','slidestats','xstats','bstats'].includes(times.engine)||trace.boots?.length!==1||times.startupRetry||!times.inputsUnchanged||times.clockDivisor!==1)
    throw Error('Requires one uninterrupted normal-clock counter profile');
  const {boot,gestures}=analyzeCounters(rows,trace,times);
  const group=(from,to,n)=>{
    const seq=gestures.filter(x=>x.from===from&&x.to===to);
    if(seq.length!==n)throw Error('Incomplete '+from+' to '+to+' group');
    return decodeSummary(seq.map(t=>t.work));
  };
  const dragStart=trace.origin+times.motion.start+500;
  return {engine:times.engine,browser:times.browser,cpus:times.systemCPUs,hash:times.hashes['unkernel-system'],
    boot:decodeSummary([boot]),cold:group('home','clock',1),reopen:group('home','stopwatch',4),
    swipe:group('stopwatch','home',5),
    drag:decodeSummary([windowCounters(rows,dragStart,dragStart+8000,times.systemCPUs)])};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const read=f=>readFileSync(resolve(process.argv[2],f),'utf8');
  const rows=read('cpu.jsonl').trim().split('\n').map(l=>JSON.parse(l));
  console.log(JSON.stringify(decodeReport(rows,JSON.parse(read('timeline.json')),JSON.parse(read('times.json'))),null,2));
}
