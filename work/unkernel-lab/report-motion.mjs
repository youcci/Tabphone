// SPDX-License-Identifier: AGPL-3.0-only
// Aggregate only complete, separately acknowledged drags. No image content.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {measureMotion} from './movement.mjs';

// Compare complete gaps only. At either edge of a window there is no
// matching frame counter. Some GPU work can also straddle a sample, so
// time deltas describe completed work and cannot be subtracted as CPU time.
export function motionIntervals(frames,submitted,start,stop){
  if(frames.length!==submitted.length)throw Error('Missing frame times');
  const keys=['serial','submissions','encodeMs','uploadMs','waitMs','writebackMs'];
  const round=n=>+n.toFixed(2);
  const intervals=[];
  let prev;
  for(let i=0;i<frames.length;i++){
    const time=submitted[i],f=frames[i];
    if(!Number.isFinite(time)||i&&time<submitted[i-1])throw Error('Invalid frame time');
    if(time<start||time>=stop||f.moved!==true)continue;
    if(prev!==undefined){
      const a=frames[prev];
      const values=keys.map(k=>f[k]-a[k]);
      if(values.some(n=>!Number.isFinite(n)||n<0))throw Error('Missing or decreasing Metal counters');
      const [packets,submissions,encode,upload,wait,writeback]=values;
      intervals.push({gapMs:round(time-submitted[prev]),updates:i-prev,packets,submissions,
        commandMs:round(encode+upload+wait+writeback),encodeMs:round(encode),
        uploadMs:round(upload),waitMs:round(wait),writebackMs:round(writeback)});
    }
    prev=i;
  }
  const sum=k=>round(intervals.reduce((sum,r)=>sum+r[k],0));
  return {count:intervals.length,coveredMs:sum('gapMs'),packets:sum('packets'),
    submissions:sum('submissions'),commandMs:sum('commandMs'),
    longest:intervals.sort((a,b)=>b.gapMs-a.gapMs).slice(0,5)};
}

// Measure only observed positions. Even a matching picture cannot tell us
// which of several outstanding inputs made the guest commit that update.
export function trackTravel(frames,submitted,{start,end}){
  if(frames.length!==submitted.length||!Number.isFinite(start)||!Number.isFinite(end)||!(end>start))
    throw Error('Missing travel window');
  let shifted=null,found=0,pictures=0,steps=0,outward=0,returned=0,away=false,max=null;
  let previous=0,last;
  for(let i=0;i<frames.length;i++){
    const t=submitted[i];
    if(t<start||t>=end)continue;
    pictures++;
    const {travel}=frames[i];
    if(travel==null)continue;
    if(!Number.isInteger(travel)||travel%4||travel< -100||travel>640)throw Error('Invalid icon displacement');
    found++;
    if(Math.abs(travel-previous)>=8){steps++;previous=travel;}
    if(shifted===null&&travel>=24)shifted=+(t-start).toFixed(2);
    if(!away&&travel>=300){away=true;outward++;}
    else if(away&&travel<=80){away=false;returned++;}
    max=Math.max(max??travel,travel);
    last=travel;
  }
  return {pictures,found,steps,firstShiftMs:shifted,outward,returned,maxPermille:max,lastPermille:last??null};
}

// Leave 100 ms before the four-second screenshot. A late displacement
// could be a settling animation. Its time is not a touch latency.
export function afterRelease(frames,submitted,end){
  if(!Number.isFinite(end)||frames.length!==submitted.length)throw Error('Missing release window');
  let pictures=0,found=0,left=null,right=null,last=null;
  for(let i=0;i<frames.length;i++){
    const elapsed=submitted[i]-end;
    if(elapsed<0||elapsed>=3900)continue;
    pictures++;
    const d=frames[i].travel;
    if(d==null)continue;
    if(!Number.isInteger(d)||d%4||d< -100||d>640)throw Error('Invalid icon displacement');
    found++;
    last=d;
    if(d>=24)left=+elapsed.toFixed(2);
    if(d<=-24)right=+elapsed.toFixed(2);
  }
  return {pictures,found,lastLeftMs:left,lastRightMs:right,lastPermille:last};
}

export function reportMotion(trace,times){
  if(!times.inputsUnchanged||times.clockDivisor!==1)throw Error('Requires completed normal-clock trial');
  const trials=times.sweepRuns??[times];
  const tracking=times.frameMoves&&times.iconTracking===2;
  const expected=times.frameMoves?'0,display,display,0,display,0,0,display':'0,30,15,20,20,15,30,0';
  if(times.sweep&&trials.map(t=>t.rate).join()!==expected)
    throw Error('Incomplete crossover');
  const runs=trials.map(({motion,rate,afterDrag},index)=>{
    const start=motion.start+500,stop=start+8000;
    const movement=measureMotion(trace,{framesMs:times.framesMs,motion});
    if(times.scanout&&!movement.display)throw Error('Missing display samples');
    const events=trace.input.filter(e=>e.phase===1&&e.began-trace.origin>=start&&e.began-trace.origin<stop);
    const ages=events.map(e=>e.ageMs).filter(Number.isFinite).sort((a,b)=>a-b);
    const delays=trace.frames.filter((_,i)=>times.framesMs[i]>=start&&times.framesMs[i]<stop)
      .map(e=>e.received-e.sent).sort((a,b)=>a-b);
    const p95=x=>x.length?+x[Math.ceil(.95*x.length)-1].toFixed(2):null;
    const intervals=motionIntervals(trace.frames,times.framesMs,start,stop);
    const travel=tracking?{...trackTravel(trace.frames,times.framesMs,motion),
      afterRelease:afterRelease(trace.frames,times.framesMs,motion.end)}:undefined;
    return {index,rate:rate??(times.frameMoves?'display':times.motionRate??0),afterDrag,...movement,intervals,travel,
      stamped:events.filter(e=>e.stamped).length,dispatchAgeP95Ms:p95(ages),transferP95Ms:p95(delays)};
  });
  const groups=[];
  for(const rate of new Set(runs.map(r=>r.rate))){
    const trials=runs.filter(t=>t.rate===rate);
    const sum=f=>trials.reduce((n,r)=>n+f(r),0);
    const seconds=sum(t=>t.windowMs)*.001;
    const totalDisplay=trials.every(t=>t.display)?Object.fromEntries(
      ['measuredMs','presents','staged','hardware','unstaged','sameSurface','panelFrames',
       'overwritten','release','removed'].map(k=>[k,sum(t=>t.display[k])])):undefined;
    const travel=tracking?{
      pictures:sum(r=>r.travel.pictures),found:sum(r=>r.travel.found),steps:sum(r=>r.travel.steps),
      outward:sum(r=>r.travel.outward),returned:sum(r=>r.travel.returned),
      firstShiftMs:trials.map(r=>r.travel.firstShiftMs)}:undefined;
    groups.push({rate,trials:trials.length,seconds,writesPerSecond:sum(r=>r.writes)/seconds,travel,
      changesPerSecond:sum(r=>r.changed)/seconds,canvasPerSecond:sum(r=>r.updates)/seconds,
      largestGapMs:Math.max(...trials.map(r=>r.largestGapMs)),
      returned:sum(r=>Number(r.afterDrag.icons&&r.afterDrag.wallpaper)),totalDisplay});
  }
  const travelNote=!times.frameMoves?undefined:
    'Display releases a pending move on a guest frame, a corner, a large movement or an 80 ms deadline. '+
    (tracking?'Travel covers the full contact. Found counts unambiguous horizontal matches. Steps count changes of at least 0.8% of screen width. First shift uses 2.4% leftward displacement. Outward and returned count observed crossings of 30% and back to 8%. Unknown samples are skipped. After release, the last displacement of at least 2.4% in each direction is recorded for 3.9 seconds. This includes settling animations.':
      'No travel estimate. The original probe skipped padded Metal frames. The independent change count used the actual row stride.');
  return {note:'Rate 0 preserves incoming moves. Each measurement covers the middle 8 seconds of a 9 second single-contact drag. Changes compare icon-row samples. Display counters cover complete worker sampling intervals only. Gaps include both window edges.',travelNote,
    browser:times.browser,groups,runs};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const read=name=>JSON.parse(readFileSync(resolve(process.argv[2],name+'.json'),'utf8'));
  console.log(JSON.stringify(reportMotion(read('timeline'),read('times')),null,2));
}
