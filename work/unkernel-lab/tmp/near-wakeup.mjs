import {readFileSync,writeFileSync} from 'node:fs';
import {decodeSchedule} from '../report-schedule.mjs';
import assert from 'node:assert/strict';
const results=[];
for (let name of process.argv.slice(2)){
 const dir='tmp/next-'+name+'/';
 const jsonl=n=>readFileSync(dir+n+'.jsonl','utf8').trim().split('\n').map(l=>JSON.parse(l));
 const rows=jsonl('schedule'),activity=jsonl('activity'),s=decodeSchedule(rows,16);
 const {epoch}=s;
 const values=['runningboardd','SpringBoard','backboardd','metal-link'];
 const group=(a,b)=>{
 const bins=activity.filter(r=>r.started>=epoch+a&&r.at<=epoch+b);
 assert(bins.length);
 const samples=Object.fromEntries(values.map(v=>[v,0]));
 let span=0;
 for(const r of bins){
   span+=r.at-r.started;
   for(const k of values)for(const v of Object.values(r.counts[k]??{}))samples[k]+=v;
 }
 const events=rows.flatMap(r=>r.events.filter(e=>e[0]>=a*1e6&&e[0]<b*1e6));
 return {fromMs:a,toMs:b,sampledMs:Math.round(span),samples,homeLeaderEvents:events.filter(e=>(e[1]&15)===1).length,
  displayLeaderEvents:events.filter(e=>(e[1]&15)===2).length};
 };
 const intervals=[[0,8000],[8000,10000],[10000,16000],[16000,30000],[30000,55000]].map(([a,b])=>group(a,b));
 const result={session:({eg:'Control profile',el:'Region profile, Settings missed swipe',em:'Control timeout',en:'Region profile, unsupported texture',eq:'CPU placement timeout',er:'Region profile with two-plane support',eu:'Second CPU placement timeout',ex:'Third CPU placement trial'})[name],intervals};
 console.log(result.session,intervals.map(i=>i.samples.runningboardd),intervals.map(i=>i.homeLeaderEvents));
 results.push(result);
}
writeFileSync('../../outputs/Tabphone-near-services.json',JSON.stringify({description:'User and kernel sample counts for selected guest services in whole sampling intervals, alongside scheduler events for the leaders of SpringBoard and backboardd. Measurements use the scheduler epoch. Missing samples cannot establish that a process is absent.',results},null,2)+'\n');
