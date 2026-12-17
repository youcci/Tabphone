import {decodeSchedule,scheduleWindow} from '../report-schedule.mjs';
import {readFileSync,writeFileSync,copyFileSync} from "node:fs";
import assert from 'node:assert/strict';
const name='el',base='tmp/next-'+name+'/',out='../../outputs/Tabphone-near-';
function json(path){return JSON.parse(readFileSync(path+'.json','utf8'))}
const f=json(base+'failure'),t=json(base+'failure-timeline');
const s=decodeSchedule(readFileSync(base+'schedule.jsonl','utf8').trim().split('\n').map(l=>JSON.parse(l)),16);
const ms=x=>Math.round(x*1000)/1000;
const checks=['return','warmReturn1','warmReturn2','warmReturn3','settingsHome','clockHome1','backHome1'];
const actions=[3,5,7,9,13,15,17].map((id,n)=>{
 const a=t.actions[id],b=t.actions[id+1], p=t.input.slice(a.packet,b?.packet), frames=t.frames.slice(a.frame,b?.frame);
 assert.equal(a.control,'swipe');
 assert.deepEqual(p.map(x=>x.phase),[0,...Array(12).fill(1),2]);
 assert(p.every(x=>x.stamped));
 const begin=p[0].began,end=p.at(-1).ended;
 const windows=[1000,2000,5000,10000].filter(d=>!b||begin+d<=b.at).map(d=>{
 const row=scheduleWindow(s,[[begin,begin+d]]);
 const result={durationMs:d,submitted:frames.filter(x=>x.sent>=begin&&x.sent<begin+d).length};
 for(let role of ['home','settings','display'])if(row[role]){
 const {running,ready,sleep,unknown,retired,completeScheduledMs}=row[role];
 result[role]={running,ready,sleep,unknown,retired,completeScheduledMs};}
 return result;
 });
 return {gesture:checks[n],verifiedHomeMs:f[checks[n]+'Ms']??null,stamped:p.length,phases:p.map(x=>x.phase),
 writeStartMs:p.map(x=>ms(x.began-a.at)),ageAtSendMs:p.map(x=>ms(x.ageMs)),writtenByMs:ms(end-a.at),
 previousActionMs:ms(a.at-t.actions[id-1].at),previousPictureMs:ms(a.at-t.frames[a.frame-1].sent),
 firstFollowingPictureMs:ms(frames.find(x=>x.sent>=begin).sent-a.at),
 firstMatchingHomePictureMs:frames.some(x=>x.match===1)?ms(frames.find(x=>x.match===1).sent-a.at):null,picturesUntilNextActionOrEnd:frames.length,windows};
});
console.table(actions.map(x=>[x.gesture,x.verifiedHomeMs,x.stamped,x.writtenByMs,x.firstFollowingPictureMs,x.firstMatchingHomePictureMs,...x.windows.slice(0,2).map(y=>y.home?.running)]));
console.log(actions.at(-1).windows.map(x=>[x.durationMs,x.home?.running,x.settings?.running,x.display?.running,x.submitted]));
const result={description:'All app-to-Home gestures from one incomplete session. Times in ms. Scheduler windows start at the first browser write and stop before the next action. Writes measure transport only. A matching picture uses the timeline classifier. The separate verification uses the live screen check.',guestVersion:f.guestVersion,engine:f.engine,sha256:f.hashes['unkernel-system'],systemCPUs:f.systemCPUs,clockDivisor:f.clockDivisor,firstGlassSeconds:f.firstGlass,glass:f.lastStatus.liveGlass,wallpaper:f.wallpaper,homeSeconds:f.fullAt,clockMs:f.clockMs,settingsMs:f.settingsMs,warmSettingsMs:f.warmSettings1Ms,failure:f.reason,actionTimeoutMs:90000,inputRecords:t.input.length,quality:s.quality,actions};
writeFileSync(out+'missed-swipe.json',JSON.stringify(result,null,2)+'\n');
copyFileSync(base+'last-backHome1.png',out+'missed-swipe.png');
const ctrl=json('tmp/next-em/failure'),tl=json('tmp/next-em/failure-timeline');
const panels=[...readFileSync('tmp/next-em.log','utf8').matchAll(/\[VM\] (\d+)s .*?\n\[Panel\] .*? (\d+) Metal packets .*? (\d+) presents/g)].map(([,s,p,v])=>({seconds:+s,packets:+p,presents:+v}));
console.log(panels.length,panels.at(-1));
writeFileSync(out+'control-timeout.json',JSON.stringify({engine:ctrl.engine,sha256:ctrl.hashes['unkernel-system'],guestVersion:ctrl.guestVersion,systemCPUs:ctrl.systemCPUs,clockDivisor:ctrl.clockDivisor,failure:ctrl.reason,displayTimeoutMs:115000,launches:tl.boots.length,frames:tl.frames.length,input:tl.input.length,panels:[...new Map(panels.map(x=>[x.seconds,x])).values()]},null,2)+'\n');
