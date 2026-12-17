// SPDX-License-Identifier: AGPL-3.0-only
// Observe decoded exits on the SpringBoard leader. No assembly, paths,
// virtual addresses or task IDs enter the diagnostic histogram.
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {scheduleGroups} from './report-schedule.mjs';
import {summarize} from './report-leaders.mjs';

const reasons=[null,'countdown','dynamicReturn','staticReturn','disabled','unsupported','unsupportedCountdown'];
const losses=['unknown','replaced','mappedElsewhere','decodedAgain','pool','ring','rebuild','reset','differentBacking'];
const histories=['unseenCompiled','otherProcess','sameProcessElsewhere','local'];
const opNames=readFileSync(new URL('./vendor/src/a64/ops.zig',import.meta.url),'utf8')
  .split('pub const H = enum(u8) {')[1].split('\n};')[0].split('\n')
  .flatMap(row=>row.match(/^    (\w+),/)?.[1]??[]);

export function unpack(key){
  if(!Number.isSafeInteger(key)||key<=0||key>=2**34)throw Error('Invalid diagnostic key');
  const raw=Math.floor(key/4);
  const reason=reasons[raw&15],loss=losses[(raw>>4)&15],op=opNames[raw>>>24];
  const length=((raw>>8)&63)+1,heat=(raw>>14)&31,shift=(raw>>19)&31;
  const countdown=reason==='countdown'||reason==='unsupportedCountdown';
  if(!reason||!loss||!op||shift>29||heat>shift||(!countdown&&heat)||
      (reason.endsWith('Return')&&loss!=='unknown'))throw Error('Invalid JIT fields');
  return {reason,loss,op,length,heat,shift,countdown,history:histories[key%4]};
}

function counters(){
  return {decoded:0,causes:{},countdownProgress:{},countdownLoss:{},countdownHistory:{},
    countdownLength:{},thresholds:{},priorCompiled:0,priorCauses:{},priorLoss:{},handedOps:{}};
}
function inc(dst,k,n){dst[k]=(dst[k]??0)+n;}
function add(row,d,n){
  row.decoded+=n;
  inc(row.causes,d.reason,n);
  inc(row.thresholds,2**d.shift,n);
  if(d.countdown){
    inc(row.countdownProgress,d.heat<8?'under256':d.heat<12?'256-4095':d.heat<14?'4096-16383':
      d.heat<16?'16384-65535':d.heat<17?'65536-131071':'131072+',n);
    inc(row.countdownLoss,d.loss,n);
    inc(row.countdownHistory,d.history,n);
    inc(row.countdownLength,d.length<=4?'1-4':d.length<=8?'5-8':d.length<=16?'9-16':d.length<=32?'17-32':'33-64',n);
  }
  if(d.reason.endsWith('Return'))inc(row.handedOps,d.op,n);
  if(d.history!=='unseenCompiled'){
    row.priorCompiled+=n;
    inc(row.priorCauses,d.reason,n);
    if(d.countdown)inc(row.priorLoss,d.loss,n);
  }
}

export function describe(rows,windows){
  const seen=summarize(rows,windows);
  const home=seen.totals['home main'];
  if(!home?.decoded)throw Error('No decoded leader stops');
  const all=counters(),components=Object.create(null);
  for(const {started,at,leaders} of rows){
    if(!windows.some(([a,b])=>started>=a&&at<=b))continue;
    for(const [name,stats] of Object.entries(leaders['home main']??{})){
      const byName=components[name]??=counters();
      let total=0,prior=0,local=0,foreign=0;
      for(const [key,n] of Object.entries(stats.reasons??{})){
        if(!Number.isSafeInteger(n)||n<=0)throw Error('Invalid reason count');
        const d=unpack(Number(key));
        add(all,d,n);add(byName,d,n);
        total+=n;
        if(d.history!=='unseenCompiled')prior+=n;
        if(d.history==='local')local+=n;
        if(d.history==='otherProcess')foreign+=n;
      }
      if(total!==stats.decoded||prior!==stats.previousJit||local!==stats.localJit||foreign!==stats.foreignJitOnly)
        throw Error('JIT histogram does not reconcile with the leader samples');
    }
  }
  if(all.decoded!==home.decoded||all.priorCompiled!==home.previousJit)throw Error('Missing JIT samples');
  return {samples:home.samples,compiled:home.compiled,coveredMs:seen.coveredMs,all,
    components:seen.homeMain.filter(c=>c.decoded).map(c=>({name:c.name,compiled:c.compiled,...components[c.name]}))};
}

export function report(rows,trace,times){
  if(times.engine!=='reasons'||!times.leaders||!times.libraries||!times.afterDrag?.icons||
      !times.afterDrag?.wallpaper||times.clockTaps!==1)throw Error('Requires full diagnostic interactions');
  const groups=scheduleGroups(trace,times);
  const data={engine:times.engine,sha256:times.hashes['unkernel-system'],cpus:times.systemCPUs,
    browser:times.browser,notes:[
      'Time samples at decoded interrupt exits on the SpringBoard leader. Only complete bins within the scheduler report windows are counted.',
      'Countdown means the compiler has not promoted this instance yet. Dynamic and static returns are compiled passes handed to a supported or unsupported interpreter operation respectively.',
      'Progress uses the current threshold minus remaining credits, clamped to zero. Side exits, conflict aging and threshold changes affect it. Counts are observations, not retired instructions.',
      'Loss uses 8192 entries per CPU for the last release at that block PC. Unknown includes cold or overwritten history. Different backing indicates a changed physical code location. A sample is not a unique eviction.',
      'Prior compiled means an earlier time sample at that file and offset. A matching offset in a different process or on a different CPU does not imply reusable code.'
    ]};
  for(const [key,events] of Object.entries(groups))data[key]=describe(rows,events.map(e=>e.window));
  return data;
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const read=f=>readFileSync(resolve(process.argv[2],f),'utf8').trim();
  console.log(JSON.stringify(report(read('activity.jsonl').split('\n').map(l=>JSON.parse(l)),
    JSON.parse(read('timeline.json')),JSON.parse(read('times.json'))),null,2));
}
