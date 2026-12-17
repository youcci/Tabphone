// SPDX-License-Identifier: AGPL-3.0-only
// Attribute wall time on the guest scheduler's clock, preserving unknown
// spans. Scheduled time includes Linux, emulator and browser worker stalls.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {analyze} from './report-timeline.mjs';
import {largestPause} from './report-libraries.mjs';

const roles=['other','home','display','clock','settings','icons'];
const wakeNames=[...roles,'interrupt','sameProcess'];
const reasons=[null,'futex','read','write','poll','timer','send','receive','ioctl','yield',
  'outsideSyscall','otherSyscall'];
const round=n=>Number(n.toFixed(3));
const add=(m,key,n)=>{m[key]=(m[key]||0)+n;};
const rounded=obj=>Object.fromEntries(Object.entries(obj).map(([k,v])=>[k,round(v)]));

export function decodeSchedule(rows,cpus){
  if(!Number.isInteger(cpus)||cpus<1||cpus>16)throw Error('Invalid virtual CPU count');
  const epoch=rows[0]?.epoch;
  const series=new Map();
  const spans=Object.fromEntries(roles.slice(1).map(role=>[role,[]]));
  let count=0,lastBatch=epoch,lastComplete=0,skew=0,maxSkew=0,reversals=0,invalid=0;
  if(!Number.isFinite(epoch)||epoch<=0)throw Error('Missing scheduling clock');
  for(const row of rows){
    if(row.error||row.first!==count||row.epoch!==epoch||!Number.isFinite(row.at)||row.at<lastBatch||
       !Array.isArray(row.events)||!Number.isSafeInteger(row.unpublished)||row.unpublished<0)
      throw Error('Incomplete scheduling trace or clock reset');
    lastBatch=row.at;
    if(!row.unpublished)lastComplete=row.at;
    for(const [ns,tag,alias,retired] of row.events){
      count++;
      const role=tag&15,type=(tag>>4)&15,detail=tag>>8&255,cpu=tag>>>16;
      if(!Number.isSafeInteger(ns)||ns<=0||!Number.isSafeInteger(tag)||tag!==(tag>>>0)||cpu>=cpus||
          !Number.isSafeInteger(alias)||alias<=0||!role||!roles[role]||type<1||type>5||
          !Number.isSafeInteger(retired)||retired<0||(type>=4&&retired!==0)||
          (type===3?!reasons[detail]:type===5?!wakeNames[detail]:detail!==0))
        throw Error('Invalid scheduling event');
      const key=role+'/'+alias;
      const s=series.get(key)??{state:null,last:epoch};
      const raw=epoch+ns/1e6;
      if(raw>row.at+1000)throw Error('Scheduling clock outside observation');
      // Separate browser workers quantize time individually. Preserve
      // publication order. Report the full adjustment to short reversals.
      if(raw<s.last){
        if(s.last-raw>1)throw Error('Scheduling clock reversed by over 1 ms');
        reversals++;
        maxSkew=Math.max(maxSkew,s.last-raw);
        skew+=s.last-raw;
      }
      const at=Math.max(s.last,raw);
      s.last=at;
      series.set(key,s);
      // A wake request may race a task that has not switched out. Only
      // count requests observed between a sleep and its actual wakeup.
      if(type===5){
        if(s.state==='sleep'&&s.request===undefined){
          s.request=at;s.source=wakeNames[detail];
        }
        continue;
      }
      if(type===4&&s.state!=='sleep')continue;
      const next=type===1?'running':type===3?'sleep':'ready';
      if(s.state!==null){
        const valid=(type===1&&s.state==='ready')||(type===4&&s.state==='sleep')||
          ((type===2||type===3)&&s.state==='running'&&s.cpu===cpu);
        if(!valid)invalid++;
        if(valid){
          const instructions=s.state==='running'?retired-s.retired:0;
          if(instructions<0)throw Error('CPU instruction counter reversed within a slice');
          if(at>s.start||instructions>0)spans[roles[role]].push({start:s.start,end:at,kind:s.state,
            reason:s.reason,waker:s.source,request:s.request,cpu:s.cpu,instructions});
        }
      }
      s.state=next;s.cpu=cpu;s.start=at;s.retired=retired;
      s.reason=type===3?reasons[detail]:undefined;
      s.request=s.source=undefined;
    }
  }
  if(!count||!lastComplete)throw Error('Empty scheduling trace');
  for(const list of Object.values(spans))list.sort((a,b)=>a.start-b.start);
  return {spans,cpus,epoch,lastComplete,quality:{records:count,participants:series.size,invalidIntervals:invalid,
    reversedTimestamps:reversals,largestCorrectionMs:round(maxSkew),totalCorrectionMs:round(skew)}};
}

export function scheduleWindow(series,windows){
  let duration=0,last=series.epoch;
  for(const [start,end] of windows){
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<last||end<=start||end>series.lastComplete)
      throw Error('Invalid scheduling window');
    duration+=end-start;last=end;
  }
  if(!duration)throw Error('Empty scheduling window');
  const result={durationMs:round(duration),windows:windows.length};
  for(const [role,spans] of Object.entries(series.spans)){
    const totals={running:0,ready:0,sleep:0};
    const waits={},wakers={};
    let longestReady=0,longestSleep=0,wakePending=0,previous=-Infinity,slices=0;
    let ms=0,retired=0;
    const clipped=new Set();
    for(const [start,end] of windows){
      for(const s of spans){
        if(s.start>=end)break;
        if(s.end<start||(s.end===start&&s.start!==s.end))continue;
        const from=Math.max(start,s.start),to=Math.min(end,s.end);
        if(from<previous)throw Error('Overlapping leaders for '+role);
        previous=to;
        const dt=to-from;
        totals[s.kind]+=dt;
        if(s.kind==='running'){
          slices++;
          if(from===s.start&&to===s.end){
            ms+=dt;
            retired+=s.instructions;
          }else clipped.add(s);
        }
        else if(s.kind==='ready')longestReady=Math.max(longestReady,dt);
        else{
          longestSleep=Math.max(longestSleep,dt);
          add(waits,s.reason,dt);
          add(wakers,s.waker??'unobserved',dt);
          if(s.request!==undefined)wakePending+=Math.max(0,to-Math.max(s.request,from));
        }
      }
    }
    const known=totals.running+totals.ready+totals.sleep;
    const edge=[...clipped].reduce((sum,s)=>sum+s.instructions,0);
    if(!Number.isSafeInteger(retired+edge))throw Error('Instruction total overflow');
    if(known)result[role]={...rounded(totals),unknown:round(duration-known),slices,
      completeScheduledMs:round(ms),retired,scheduledMips:ms?round(retired/ms/1000):null,
      excludedEdgeInstructions:edge,
      longestReady:round(longestReady),longestSleep:round(longestSleep),waits:rounded(waits),
      wakers:rounded(wakers),wakePending:round(wakePending)};
  }
  return result;
}

// Measure only observed running time. Do not infer a migration in the
// gap between separate actions or from the CPU that requested a wakeup.
export function homePlacement(series,windows,target=null){
  if(target!==null&&(!Number.isInteger(target)||target<0||target>=series.cpus))
    throw Error('Invalid placement target');
  const {home,durationMs}=scheduleWindow(series,windows);
  if(!home||home.unknown||!home.running||series.quality.invalidIntervals)
    throw Error('Incomplete scheduling data for CPU placement');
  const cpuMs=Array(series.cpus).fill(0);
  let switches=0,segments=0;
  for(const [a,b] of windows){
    let prev=null;
    for(const s of series.spans.home){
      if(s.start>=b)break;
      if(s.kind!=='running'||s.end<=a)continue;
      const dt=Math.min(s.end,b)-Math.max(s.start,a);
      if(dt<=0)continue;
      if(target!==null&&s.cpu!==target)throw Error('SpringBoard ran outside requested affinity');
      if(prev!==null&&prev!==s.cpu)switches++;
      segments++;
      cpuMs[s.cpu]+=dt;
      prev=s.cpu;
    }
  }
  const total=cpuMs.reduce((a,b)=>a+b,0);
  if(!total||round(total)!==home.running)throw Error('CPU placement totals disagree');
  return {durationMs,windows:windows.length,runningMs:home.running,readyMs:home.ready,
    sleepMs:home.sleep,scheduledMips:home.scheduledMips,segments,switches,
    cpusUsed:cpuMs.filter(v=>v>0).length,largestSharePercent:round(100*Math.max(...cpuMs)/total),
    cpuMs:cpuMs.map(round)};
}

export function placementReport(rows,trace,times){
  const groups=scheduleGroups(trace,times);
  const series=decodeSchedule(rows,times.systemCPUs);
  if(times.homeCPU!==undefined&&(!Number.isInteger(times.homeCPU)||times.homeCPUVerified!==true))
    throw Error('Unconfirmed affinity');
  return {engine:times.engine,kernel:times.hashes['unkernel-system'],systemCPUs:times.systemCPUs,
    target:times.homeCPU??null,quality:series.quality,
    notes:['SpringBoard leader on virtual CPUs. CPU times include parts of running slices inside each window. Zero-duration slices are excluded.',
      'Switches count changes of CPU between consecutive running segments within the same action. CPU indices start at zero.'],
    ...Object.fromEntries(Object.entries(groups).map(([name,events])=>
      [name,homePlacement(series,events.map(e=>e.window),times.homeCPU)]))};
}

export function scheduleGroups(trace,times){
  if(!['sched','near-sched','reasons'].includes(times.engine)||times.clockDivisor!==1||!times.inputsUnchanged||!times.wallpaper||
      !times.motion||times.sweep||trace.boots?.length!==1||times.startupRetry)
    throw Error('Requires one uninterrupted full scheduling run');
  const timeline=analyze(trace,times);
  const group=(from,to,n)=>{
    const list=timeline.transitions.filter(t=>t.from===from&&t.to===to);
    if(list.length!==n)throw Error('Missing screen transitions');
    return list.map(t=>{
      const a=trace.actions[t.action];
      const start=trace.input[a.packet].began;
      const frames=trace.frames.slice(a.frame,a.frame+t.updates).map(f=>f.sent);
      const end=frames.at(-1);
      return {window:[start,end],gap:largestPause(frames,start,end)};
    });
  };
  const dragStart=trace.origin+times.motion.start+500,dragEnd=dragStart+8000;
  const pictures=trace.frames.filter(f=>f.moved===true).map(f=>f.sent);
  if(!pictures.some(t=>t>=dragStart&&t<dragEnd))throw Error('No observed picture motion');
  const drag=[{window:[dragStart,dragEnd],gap:largestPause(pictures,dragStart,dragEnd)}];
  return {coldClock:group('home','clock',1),reopen:group('home','stopwatch',4),
    returnHome:group('stopwatch','home',5),drag};
}

export function scheduleReport(rows,trace,times){
  const groups=scheduleGroups(trace,times);
  const series=decodeSchedule(rows,times.systemCPUs);
  const summarize=events=>({all:scheduleWindow(series,events.map(e=>e.window)),
    largestGapPerGesture:scheduleWindow(series,events.map(e=>e.gap))});
  const result={browser:times.browser,systemCPUs:times.systemCPUs,jitBudget:times.jitBudget,
    kernel:times.hashes['unkernel-system'],quality:series.quality,
    notes:['Times are milliseconds for process leaders on the guest Linux scheduler. Roles are SpringBoard, backboardd, MobileTimer, Preferences and iconservicesagent.',
      'Running includes Linux, emulation, and any delay while the browser worker held the virtual CPU. Ready means runnable and awaiting dispatch. Sleep ends at runnable wakeup.',
      'Retired ARM64 instructions and scheduled MIPS use only whole matched CPU slices. ExcludedEdgeInstructions counts the entire slices clipped by a window boundary once, without estimating their contribution.',
      'Wait groups use the Linux system call at switch-out. Wakers label the context requesting wakeup. Neither proves which guest service caused a wait. WakePending is part of sleep.',
      'The reader checks the record sequence. Invalid transitions and intervals without two boundaries contribute no time to known states. Reversed timestamps of at most 1 ms are aligned to the preceding event on that task.',
      'Transitions use the first worker input write through the worker frame matching the target. Each pause group adds the longest inter-frame gap per action, including the first update. Drag uses changes in the sampled icon rows during the central eight seconds.'],
    ...Object.fromEntries(Object.entries(groups).map(([name,events])=>[name,summarize(events)]))};
  for(const key of ['coldClock','reopen','returnHome','drag']){
    const {all,largestGapPerGesture:gap}=result[key];
    if(!all.home||!gap.home)throw Error('Missing SpringBoard schedule');
  }
  return result;
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const load=file=>readFileSync(resolve(process.argv[2],file),'utf8').trim();
  const rows=load('schedule.jsonl').split('\n').map(s=>JSON.parse(s));
  const report=process.argv.includes('--placement')?placementReport:scheduleReport;
  console.log(JSON.stringify(report(rows,JSON.parse(load('timeline.json')),JSON.parse(load('times.json'))),null,2));
}
