// SPDX-License-Identifier: AGPL-3.0-only
// One time sample per virtual CPU per tick, subject to VM load. Count
// samples in intervals and leave missed ticks missing. The JS drain and
// log timers introduce binning error, so these are approximate shares.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {median} from './client.mjs';
import {analyze} from './report-timeline.mjs';

export function sampleWindow(bins,start,end){
  const samples={},tiers={};
  let first,last;
  let ticks=0,active=0;
  let longestBinMs=0;
  for(const {started,at,counts,jit} of bins){
    if(at<=start&&jit)first=jit;
    if(at<=end&&jit)last=jit;
    const t=(started+at)/2;
    if(t<start||t>=end)continue;
    longestBinMs=Math.max(longestBinMs,at-started);
    for(const [name,row] of Object.entries(counts))for(const [tier,count] of Object.entries(row)){
      if(!Number.isSafeInteger(count)||count<=0)throw Error('Invalid sample count');
      const process=samples[name]??={total:0};
      process.total+=count;
      process[tier]=(process[tier]||0)+count;
      tiers[tier]=(tiers[tier]||0)+count;
      if(tier!=='idle')active+=count;
      ticks+=count;
    }
  }
  if(!ticks)return null;
  const jit=first&&last&&Object.fromEntries(Object.keys(first).map(k=>[k,last[k]-first[k]]));
  const byProcess=Object.fromEntries(Object.entries(samples).sort((a,b)=>b[1].total-a[1].total));
  return {ms:Math.round(end-start),ticks,active,longestBinMs:Math.round(longestBinMs),tiers,jit,byProcess};
}

export function activityReport(trace,times,bins){
  const {transitions}=analyze(trace,times);
  const screens=[];
  for(const {action,from,to,firstMatchingUpdateMs} of transitions){
    const a=trace.actions[action],end=a.at+firstMatchingUpdateMs;
    const complete=sampleWindow(bins,a.at,end);
    if(!complete)throw Error('No CPU samples for transition '+action);
    const times=[a.at];
    for(const f of trace.frames.slice(a.frame)){
      if(f.received>end+.1)break;
      times.push(f.received);
    }
    let longest=1;
    for(let i=2;i<times.length;i++)if(times[i]-times[i-1]>times[longest]-times[longest-1])longest=i;
    const start=times[longest-1];
    const pause=sampleWindow(bins,start,times[longest]);
    screens.push({action,from,to,complete,gapAfterMs:Math.round(start-a.at),pause});
  }
  if(!screens.length)throw Error('No measured screen changes');
  return screens;
}

// CPU equivalents are estimated from observed time samples. Concurrent
// workers can contribute more compile time than the wall-clock interval.
export function activitySummary(trace,times,bins,results){
  const percent=(n,d)=>d?Math.round(1000*n/d)/10:null;
  const clean=r=>{
    if(!r)return;
    const {ms,ticks,active,tiers,jit,byProcess}=r;
    const cpus=n=>Math.round(n*10*times.systemCPUs/ticks)/10;
    const user=active-(tiers.kernel??0);
    return {ms,activeCPUs:cpus(active),userDecodedPct:percent(tiers.decoded??0,user),
      userCompiledPct:percent(tiers.compiled??0,user),kernelPct:percent(tiers.kernel??0,active),
      jitCompiled:jit?.compiled,compileWorkerMs:jit?.compileMs,
      homeCPUs:cpus(byProcess.SpringBoard?.total??0),displayCPUs:cpus(byProcess.backboardd?.total??0),
      clockCPUs:cpus(byProcess.MobileTimer?.total??0),otherCPUs:cpus(byProcess.other?.total??0)};
  };
  const stats=list=>list.length?Object.fromEntries(Object.keys(list[0]).map(key=>{
    const values=list.map(r=>r[key]).filter(Number.isFinite);
    return [key,values.length?Number(median(values).toFixed(2)):null];
  })):null;
  const out={beforeFirstInput:clean(sampleWindow(bins,bins[0].started,trace.actions[0].at))};
  const groups={cold:t=>t.from==='home'&&t.to==='clock',warm:t=>t.from==='home'&&t.to==='stopwatch',
    back:t=>t.from==='stopwatch'&&t.to==='home'};
  for(const [key,filter] of Object.entries(groups)){
    const rows=results.filter(filter);
    if(!rows.length)continue;
    out[key]={samples:rows.length,complete:stats(rows.map(r=>clean(r.complete))),
      pause:stats(rows.map(r=>clean(r.pause)).filter(Boolean))};
  }
  return out;
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const load=key=>readFileSync(resolve(process.argv[2],key),'utf8');
  const bins=load('activity.jsonl').trim().split('\n').map(line=>JSON.parse(line));
  const trace=JSON.parse(load('timeline.json')),times=JSON.parse(load('times.json'));
  const results=activityReport(trace,times,bins);
  console.log(JSON.stringify({summary:activitySummary(trace,times,bins,results),results},null,2));
}
