import {decodeSchedule,scheduleWindow,homePlacement} from '../report-schedule.mjs';
import {regionSamples} from '../report-near.mjs';
import {analyze} from '../report-timeline.mjs';
import {measureMotion} from '../movement.mjs';
import {readFileSync,writeFileSync,copyFileSync} from "node:fs";
import assert from 'node:assert/strict';
const name='en',base='tmp/next-'+name+'/',out='../../outputs/Tabphone-near-';
function json(path){return JSON.parse(readFileSync(base+path+'.json','utf8'))}
const lines=part=>readFileSync(base+part+'.jsonl','utf8').trim().split('\n').map(l=>JSON.parse(l));
const f=json('failure'),t=json('failure-timeline'),activity=lines('activity'),s=decodeSchedule(lines('schedule'),16);
const a=analyze(t,f);
const windows=(from,to,n)=>{
 const rows=a.transitions.filter(x=>x.from===from&&x.to===to);
 assert.equal(rows.length,n);
 return rows.map(x=>{const action=t.actions[x.action];return [t.input[action.packet].began,t.frames[action.frame+x.updates-1].sent]});
};
const start=t.origin+f.motion.start+500;
const groups={coldClock:windows('home','clock',1),reopen:windows('home','stopwatch',4),returnHome:windows('stopwatch','home',5),drag:[[start,start+8000]]};
const result={description:'Incomplete session. Aggregate evidence recorded before the unsupported texture stopped verification. No successful post-drag check. Excluded from completed speed measurements.',guestVersion:f.guestVersion,engine:f.engine,sha256:f.hashes['unkernel-system'],systemCPUs:f.systemCPUs,clockDivisor:f.clockDivisor,firstGlassSeconds:f.firstGlass,glass:f.lastStatus.liveGlass,wallpaper:f.wallpaper,homeSeconds:f.fullAt,clockMs:f.clockMs,settingsMs:f.settingsMs,warmSettingsMs:f.warmSettings1Ms,failure:f.reason,quality:s.quality,
 warmClock:[f.warmClock1Ms,f.warmClock2Ms,f.warmClock3Ms,f.warmClock4Ms],homeSwipes:[f.returnMs,f.warmReturn1Ms,f.warmReturn2Ms,f.warmReturn3Ms,f.settingsHomeMs,f.clockHome1Ms,f.backHome1Ms]};
for(let [label,group] of Object.entries(groups)){
 const {home}=scheduleWindow(s,group);
 const r=result[label]={...homePlacement(s,group),completeMs:home.completeScheduledMs,retired:home.retired,...regionSamples(activity,group)};
 console.log(label,r.scheduledMips,r.decodedPercent,r.user,r.retired,r.globalJit.modulesPerSecond,r.cpusUsed);
}
const m=measureMotion(t,f);
console.log('motion',Object.keys(m),m.changed,m.updates,m.average);
console.log(result.warmClock,result.homeSwipes)
result.drag.unverifiedMovement={updates:m.updates,changes:m.changed,perSecond:m.average};
writeFileSync(out+'texture-rejection.json',JSON.stringify(result,null,2)+'\n');
copyFileSync(base+'failure.png',out+'texture-rejection.png');
