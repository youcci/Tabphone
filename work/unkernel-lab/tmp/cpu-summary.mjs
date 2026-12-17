import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {activityReport,sampleWindow} from '../report-activity.mjs';
import {median} from '../client.mjs';
const path='tmp/next-'+process.argv[2]+'/';
const read=k=>readFileSync(path+k,'utf8');
const trace=JSON.parse(read('timeline.json')),saved=existsSync(path+'times.json');
const times=JSON.parse(read(saved?'times.json':'intermediate.json'));
const bins=read('activity.jsonl').trim().split('\n').map(l=>JSON.parse(l));
const results=activityReport(trace,times,bins);
const percent=(n,d)=>d?Math.round(1000*n/d)/10:0;
const clean=r=>{
  if(!r)return;
  const {ms,ticks,active,tiers,jit,byProcess}=r;
  const cpus=r=>Math.round(r*10/(ticks/8))/10;
  return {ms,activeCPUs:cpus(active),userDecodedPct:percent(tiers.decoded??0,active-(tiers.kernel??0)),
    userCompiledPct:percent(tiers.compiled??0,active-(tiers.kernel??0)),
    kernelPct:percent(tiers.kernel??0,active),jitCompiled:jit?.compiled,compileWorkerMs:jit?.compileMs,
    homeCPUs:cpus(byProcess.SpringBoard?.total??0),displayCPUs:cpus(byProcess.backboardd?.total??0),
    clockCPUs:cpus(byProcess.MobileTimer?.total??0),
    otherCPUs:cpus(byProcess.other?.total??0)};
};
const summary={boot:clean(sampleWindow(bins,bins[0].started+5000,trace.actions[0].at))};
for(const [key,filter] of Object.entries({cold:t=>t.from==='home'&&t.to==='clock',warm:t=>t.from==='home'&&t.to==='stopwatch',back:t=>t.from==='stopwatch'&&t.to==='home'})){
  const rows=results.filter(filter);
  if(!rows.length)continue;
  const stats=list=>list.length?Object.fromEntries(Object.keys(list[0]).map(k=>[k,Number(median(list.map(r=>r[k])).toFixed(2))])):null;
  summary[key]={samples:rows.length,complete:stats(rows.map(r=>clean(r.complete))),pause:stats(rows.map(r=>clean(r.pause)).filter(Boolean))};
}
if(saved)writeFileSync(path+'cpu-summary.json',JSON.stringify(summary,null,2)+'\n');
console.log(JSON.stringify({boot:summary.boot,cold:summary.cold?.complete,warm:summary.warm?.pause,back:summary.back?.complete}));
