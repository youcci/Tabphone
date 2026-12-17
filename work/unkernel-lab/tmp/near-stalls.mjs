import {decodeSchedule} from '../report-schedule.mjs';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const failures=[];
for(const id of process.argv.slice(2)){
  const base='tmp/next-'+id+'/';
  const read=file=>readFileSync(base+file,'utf8');
  const f=JSON.parse(read('failure.json')),timeline=JSON.parse(read('failure-timeline.json'));
  assert.equal(f.reason,'Timed out waiting for the guest display service');
  assert.equal(timeline.frames.length,0); assert.equal(timeline.boots.length,1);
  const rows=read('schedule.jsonl').trim().split('\n').map(l=>JSON.parse(l));
  const trace=decodeSchedule(rows,16);
  const failure={engine:f.engine,hash:f.hashes['unkernel-system'],homeCPU:f.homeCPU??null,verified:f.homeCPUVerified??null,
    failure:f.reason,displayTimeoutMs:id==='ex'?60000:115000,frames:timeline.frames.length,inputs:timeline.input.length,quality:trace.quality,
    observedUntilMs:Math.round(trace.lastComplete-trace.epoch)};
  for(const [role,tag] of [['home',1],['display',2]]){
    const events=rows.flatMap(r=>r.events.filter(e=>(e[1]&15)===tag));
    const [ns,t]=events.at(-1),lastMs=Math.round(ns/1e6);
    assert.equal((t>>4)&15,3); assert.equal((t>>8)&255,1);
    failure[role]={records:events.length,firstMs:Math.round(events[0][0]/1e6),lastMs,finalEvent:'futex sleep',noLaterEventsMs:failure.observedUntilMs-lastMs};
  }
  failures.push(failure);
}
const result={notes:['Only the SpringBoard (home) and backboardd (display) thread group leaders are traced here. A futex wait does not identify a dependency or show a deadlock.','Times are rounded to the closest millisecond on the scheduler clock. The optional affinity command runs during the second guest status poll, roughly 60 seconds after starting launchd.'],failures};
writeFileSync('../../outputs/Tabphone-near-stalls.json',JSON.stringify(result,null,2)+'\n');
for(let r of failures)console.log(r.engine,r.homeCPU,r.verified,r.home.lastMs,r.display.lastMs,r.quality.invalidIntervals);
