// SPDX-License-Identifier: AGPL-3.0-only
// Calculate cadence on the browser timeline. This measures frames sent to
// the canvas, not optical latency or the hardware display refresh rate.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {median} from './client.mjs';

export function cadence(frames){
  if(!Array.isArray(frames)||frames.some((v,i)=>!Number.isFinite(v)||v<0||(i&&v<frames[i-1])))
    throw Error('Expected monotonic browser times');
  let peak=0,start=0;
  const gaps=[];
  for(let i=0;i<frames.length;i++){
    while(frames[i]-frames[start]>=1000)start++;
    peak=Math.max(peak,i-start+1);
    if(i)gaps.push(frames[i]-frames[i-1]);
  }
  return {frames:frames.length,peakInOneSecond:peak,medianGapMs:gaps.length?median(gaps):null};
}
// A one-second peak can be produced by a short burst. Report the busiest
// five seconds as well, including gaps and pauses within that interval.
export function fiveSeconds(frames){
  if(frames.length<2||frames.at(-1)-frames[0]<5000)return null;
  let end=0,from=0,count=0;
  for(let i=0;i<frames.length&&frames[i]+5000<=frames.at(-1);i++){
    while(end<frames.length&&frames[end]<frames[i]+5000)end++;
    if(end-i>count){count=end-i;from=i;}
  }
  const slice=frames.slice(from,from+count);
  const gaps=slice.map((t,i)=>(slice[i+1]??slice[0]+5000)-t);
  return {startMs:slice[0],updates:count,perSecond:count/5,largestGapMs:Math.max(...gaps)};
}
export function summarize(data,telemetry){
  const summary={configuredHz:data.refresh,clockDivisor:data.clockDivisor,cpus:data.systemCPUs,
    fullHomeSeconds:data.fullAt??(data.wallpaper?data.homeAt:null),gridSeconds:data.homeAt,
    clockTaps:data.clockTaps,clockMs:data.clockMs,stopwatchMs:data.stopwatchMs,returnMs:data.returnMs,
    saveMs:data.saveMs,resumePanelMs:data.resumePanelMs,resumeToStopwatchMs:data.resumeToStopwatchMs,
    display:cadence(data.framesMs),bestFiveSeconds:fiveSeconds(data.framesMs)};
  for(const name of ['completedRounds','completedCycles','totalMs','noASTC'])
    if(data[name]!==undefined)summary[name]=data[name];
  const warm=Object.entries(data).filter(([k])=>/^warmClock\d+Ms$/.test(k)).map(([,v])=>v);
  if(warm.length)summary.warmClock={samples:warm,medianMs:median(warm)};
  for(const [key,re] of [['warmSettings',/^warmSettings\d+Ms$/],['swipeHome',/^(?:return|settingsHome|(?:clockHome|backHome|warmReturn)\d+)Ms$/]]){
    const samples=Object.entries(data).filter(([k])=>re.test(k)).map(([,v])=>v);
    if(samples.length)summary[key]={samples,medianMs:median(samples)};
  }
  if(data.inputMs?.length)summary.inputs=data.inputMs.map(({control,ms,frame},i,events)=>{
    const end=events[i+1]?.frame??data.framesMs.length;
    return {control,ms,firstSubsequentUpdateMs:frame<end?data.framesMs[frame]-ms:null,
      ...cadence(data.framesMs.slice(frame,end))};
  });
  // A missed unlock can leave the Lock Screen animating for many
  // seconds. Measure the same interval again after the first app tap.
  const firstTap=data.inputMs?.find(e=>e.control==='screen');
  if(firstTap&&data.clockMs){
    const frames=data.framesMs.slice(firstTap.frame);
    summary.afterClockTap={...cadence(frames),bestFiveSeconds:fiveSeconds(frames)};
  }
  if(telemetry)summary.counters=telemetry;
  return summary;
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const dir=process.argv[2];
  const data=JSON.parse(readFileSync(resolve(dir,'times.json'),'utf8'));
  let telemetry;
  try{telemetry=JSON.parse(readFileSync(resolve(dir,'telemetry.jsonl'),'utf8').trim().split('\n').at(-1));}
  catch(e){if(e.code!=='ENOENT')throw e;}
  console.log(JSON.stringify(summarize(data,telemetry),null,2));
}
