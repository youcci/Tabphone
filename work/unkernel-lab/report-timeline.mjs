// SPDX-License-Identifier: AGPL-3.0-only
// Frame and gesture times use the page clock. Counts include
// non-display GPU clients that ran concurrently. Neither CPU idle times
// nor physical scanout latency can be inferred by subtracting them.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {median} from './client.mjs';

export function analyze(trace,times){
  const {frames,actions,input,origin}=trace;
  if(!frames.length||frames.length!==times.framesMs.length)throw Error('Missing canvas updates');
  const round=n=>Number.isFinite(n)?Number(n.toFixed(2)):null;
  const stats=list=>{
    const sorted=list.filter(Number.isFinite).sort((a,b)=>a-b);
    if(!sorted.length)return null;
    return {count:sorted.length,median:round(median(sorted)),p95:round(sorted[Math.ceil(sorted.length*.95)-1])};
  };
  const submit=frames.map((frame,i)=>origin+times.framesMs[i]-frame.received);
  if(submit.some(ms=>!Number.isFinite(ms)||ms<0))throw Error('Mismatched frame sequence');
  // A fresh worker can report a slightly different timeOrigin from the
  // page. A negative delivery time invalidates comparisons in both
  // directions. Keep page-local measurements and report the discrepancy
  // instead of clamping the times or discarding only negative samples.
  const delivery=frames.map(f=>f.received-f.sent);
  const negativeFrames=delivery.filter(ms=>ms<0);
  const negativeWrites=actions.filter(a=>input[a.packet]?.began<a.at).length;
  const clockMismatch=negativeFrames.length||negativeWrites?{
    negativeFrames:negativeFrames.length,negativeWrites,
    minimumFrameDeltaMs:round(delivery.reduce((min,ms)=>Math.min(min,ms),Infinity))
  }:undefined;
  const transitions=[];
  const firstDrag=times.sweepRuns?.[0]?.motion?.start??times.motion?.start;
  for(const [i,a] of actions.entries()){
    // The remaining horizontal movement test and any page resets do not
    // target Clock or Stopwatch. A moving image can cross a color patch.
    if(firstDrag!==undefined&&a.at-origin>=firstDrag-1)break;
    const last=actions[i+1];
    const rows=frames.slice(a.frame,last?.frame),events=input.slice(a.packet,last?.packet);
    const before=frames[a.frame-1];
    if(!before||!rows.length||!events.length)continue;
    // Do not infer the destination from the next draw alone. A running
    // animation or the Clock app can repaint without an input event.
    const expected=a.control==='swipe'?[1]:before.match===1?[2,3]:before.match===3?[2]:[];
    const index=rows.findIndex(f=>expected.includes(f.match));
    if(index<0||rows[index].match===before.match)continue;
    const dest=rows[index],duration=dest.received-a.at;
    // Match the exact set of displayed updates back to the input.
    // Include the gap between the input and the first submitted frame.
    const timesMs=times.framesMs.slice(a.frame,a.frame+index+1);
    const inputMs=a.at-origin;
    const throughSubmit=timesMs.at(-1)-inputMs;
    const gaps=timesMs.map((ms,n)=>ms-(timesMs[n-1]??inputMs));
    const elapsed=key=>round(dest[key]-before[key]);
    const release=events.find(e=>e.phase===2||e.phase===3);
    const screen=['other','home','stopwatch','clock'];
    const record={action:i,from:screen[before.match],to:screen[dest.match],control:a.control,
      inputPackets:events.length,firstWriteMs:clockMismatch?null:round(events[0].began-a.at),
      releaseSentMs:clockMismatch?null:round(release?.ended-a.at),firstUpdateMs:round(rows[0].received-a.at),
      firstMatchingUpdateMs:round(duration),updates:index+1,
      firstMatchingSubmitMs:round(throughSubmit),largestSubmitGapMs:round(Math.max(...gaps)),
      updatesPerSecond:throughSubmit>0?round(timesMs.length*1000/throughSubmit):null,transactions:elapsed('serial'),
      submissions:elapsed('submissions'),encodeMs:elapsed('encodeMs'),uploadMs:elapsed('uploadMs'),
      validationAndMapMs:elapsed('waitMs'),writebackMs:elapsed('writebackMs')};
    transitions.push(record);
  }
  const returning=transitions.filter(t=>t.control==='swipe'&&t.from==='stopwatch'&&t.to==='home');
  const warm=transitions.filter(t=>t.control==='screen'&&t.from==='home'&&t.to==='stopwatch');
  const summarize=rows=>Object.fromEntries(['firstWriteMs','releaseSentMs','firstUpdateMs','firstMatchingUpdateMs',
    'updates','firstMatchingSubmitMs','largestSubmitGapMs','updatesPerSecond','transactions','submissions','encodeMs','uploadMs','validationAndMapMs','writebackMs'].map(k=>[k,stats(rows.map(t=>t[k]))]));
  const physical=input.filter(e=>e.phase!=null);
  const stamped=physical.filter(e=>e.stamped);
  const timestamps=times.timestamps?{events:physical.length,stamped:stamped.length,
    arrivalFallback:physical.length-stamped.length,ageAtSendMs:stats(stamped.map(e=>e.ageMs))}:undefined;
  return {frames:frames.length,timestamps,clockMismatch,workerToPageMs:clockMismatch?null:stats(delivery),
    samplingMs:stats(frames.map(f=>f.done-f.received)),pageToSubmitMs:stats(submit),
    fromStopwatch:summarize(returning),toStopwatch:summarize(warm),transitions};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const load=key=>JSON.parse(readFileSync(resolve(process.argv[2],key+'.json'),'utf8'));
  console.log(JSON.stringify(analyze(load('timeline'),load('times')),null,2));
}
