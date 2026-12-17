// SPDX-License-Identifier: AGPL-3.0-only
// Join scheduling counters and user-mode samples using identical windows.
// No guest addresses, identifiers or raw sample rows enter the report.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {scheduleGroups,scheduleReport} from './report-schedule.mjs';
import {summarize} from './report-leaders.mjs';

const round=v=>Number(v.toFixed(2));
const fields=['compiled','freed','failed','compileMs'];
export function regionSamples(rows,windows){
  let last;
  const delta={coveredMs:0,compiled:0,freed:0,failed:0,compileMs:0};
  for(const row of rows){
    if(!Number.isFinite(row.started)||!Number.isFinite(row.at)||row.started>=row.at||
      (last&&row.started<last.at))throw Error('Overlapping or invalid sample clocks');
    const include=last&&last.at===row.started&&windows.some(([a,b])=>row.started>=a&&row.at<=b);
    if(include)delta.coveredMs+=row.at-row.started;
    for(const k of fields){
      const v=row.jit?.[k];
      if(!Number.isSafeInteger(v)||v<0||(last&&v<last.jit[k]))throw Error('Missing or reset JIT counters');
      if(include)delta[k]+=v-last.jit[k];
    }
    last=row;
  }
  if(!delta.coveredMs)throw Error('No matching compiler samples');
  delta.modulesPerSecond=round(delta.compiled*1000/delta.coveredMs);
  delta.coveredMs=round(delta.coveredMs);
  const seen=summarize(rows,windows);
  const main=seen.totals['home main'];
  if(!main?.samples)throw Error('No main thread samples');
  return {sampledMs:seen.coveredMs,user:main.samples,compiled:main.compiled,decoded:main.decoded,
    decodedPercent:round(100*main.decoded/main.samples),other:main.samples-main.decoded-main.compiled,
    globalJit:delta};
}

export function regionReport(rows,activity,trace,times){
  if(!times.leaders||!times.libraries||!times.activity||!times.afterDrag?.icons||
      !times.afterDrag?.wallpaper||times.clockTaps!==1)
    throw Error('Expected leader sampling, one Clock tap and a full return to Home');
  const scheduled=scheduleReport(rows,trace,times);
  const groups=scheduleGroups(trace,times);
  const result={engine:times.engine,kernel:scheduled.kernel,browser:times.browser,
    systemCPUs:times.systemCPUs,jitBudget:times.jitBudget,quality:scheduled.quality,
    notes:['The process leader is SpringBoard. Scheduled time can include host stalls and guest kernel work.',
      'Instructions and MIPS use only complete scheduler slices on a single virtual CPU. User samples count complete bins inside the same windows. Other includes tiers outside decoded or compiled.',
      'Global JIT counters include all workers. The differences exclude gaps between reported bins. Compile time across concurrent workers can exceed elapsed time. Cache lookups can reuse previously compiled browser modules.']};
  for(const [name,events] of Object.entries(groups)){
    const windows=events.map(e=>e.window);
    const {home,durationMs}=scheduled[name].all;
    if(home.unknown>0||!home.completeScheduledMs)throw Error('Missing main thread coverage');
    result[name]={windows:windows.length,durationMs,scheduledMs:home.running,
      completeMs:home.completeScheduledMs,retired:home.retired,edgeInstructions:home.excludedEdgeInstructions,
      scheduledMips:home.scheduledMips,...regionSamples(activity,windows)};
  }
  return result;
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const read=f=>readFileSync(resolve(process.argv[2],f),'utf8').trim();
  const lines=f=>read(f+'.jsonl').split('\n').map(l=>JSON.parse(l));
  console.log(JSON.stringify(regionReport(lines('schedule'),lines('activity'),
    JSON.parse(read('timeline.json')),JSON.parse(read('times.json'))),null,2));
}
