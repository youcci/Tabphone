// SPDX-License-Identifier: AGPL-3.0-only
// Read the local diagnostic log. Only fixed labels and numeric counters leave
// the parser. Never include a raw guest line, argument or error message.
import {readFileSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export function launchStage(bits){
  if(!Number.isInteger(bits)||bits<0||bits>16383)throw Error('Invalid launch record');
  for(const [mask,label] of [[8192,'failed'],[2048,'exit'],[1024,'image'],[512,'replace'],
    [256,'proxy'],[128,'loaded'],[64,'loading'],[32,'child'],[16,'fork'],[15,'request']])
    if(bits&mask)return label;
  return 'unobserved';
}
export function bootTrace(log){
  const execMs={},rounds=[];
  for(const [,ms,name] of log.matchAll(/BOOTEXEC (\d{1,8}) (SpringBoard|runningboardd|backboardd)\b/g))
    execMs[name]??=Number(ms);
  for(const [,seq,elapsed,rows,dropped] of log.matchAll(/BOOTROUND ([1-5]) (\d{1,8}) (\d{1,3}) (\d{1,4})\b/g)){
    if(rounds[seq-1])continue;
    rounds[seq-1]={seq:+seq,elapsedMs:+elapsed,rows:+rows,dropped:+dropped,jobs:{},pending:[],unchangedKevent:[]};
  }
  for(const [,seq,name,bits] of log.matchAll(/BOOTJOB ([1-5]) (SpringBoard|runningboardd|backboardd) (\d{1,5})\b/g)){
    const r=rounds[seq-1];
    if(!r)continue;
    const records=r.jobs[name]??=[];
    if(!records.some(x=>x.bits===+bits))records.push({bits:+bits,stage:launchStage(+bits)});
  }
  for(const [,seq,name] of log.matchAll(/BOOTWAIT ([2-5]) (SpringBoard|backboardd) L kevent_id 0 other 1 1\b/g)){
    const r=rounds[seq-1];
    if(r&&!r.unchangedKevent.includes(name))r.unchangedKevent.push(name);
  }
  for(const [,seq,total,incomplete] of log.matchAll(/BOOTPROXY ([1-5]) (\d{1,4}) (\d{1,4}) \d+ \d+ \d+\b/g)){
    const r=rounds[seq-1];
    if(r)r.proxies??={total:+total,incomplete:+incomplete};
  }
  for(const [,seq,bits,step] of log.matchAll(/BOOTSTEP ([1-5]) (\d{1,5}) (\d{1,3})\b/g)){
    const r=rounds[seq-1];
    if(r&&r.pending.length<Math.min(8,r.proxies?.incomplete??0))
      r.pending.push({bits:+bits,stage:launchStage(+bits),step:+step});
  }
  return {execMs,rounds:rounds.filter(Boolean)};
}

export function trial(dir){
  const results=['first-frame','failure','times'].map(f=>resolve(dir,f+'.json')).filter(f=>existsSync(f));
  if(results.length!==1)throw Error('Expected one finished browser run');
  const m=JSON.parse(readFileSync(results[0],'utf8'));
  const log=readFileSync(dir+'.log','utf8');
  const trace=bootTrace(log);
  const samples=readFileSync(resolve(dir,'telemetry.jsonl'),'utf8').trim().split('\n');
  const last=JSON.parse(samples.at(-1));
  const firstFrame=m.firstFrameOnly&&m.launchesMs?.length===1&&m.firstFrameSeconds>0;
  const outcome=firstFrame?'firstFrame':m.fullAt>0?'home':
    m.reason==='Timed out waiting for the guest display service'&&m.framesMs?.length===0?'noDisplay':
    m.reason==='Timed out waiting for the first presentation after panel link'&&m.framesMs?.length===0?'noFrame':'other';
  return {outcome,firstFrameSeconds:firstFrame?m.firstFrameSeconds:null,
    lastMetalPacket:last.relay?.serial??null,lastSampleMs:Math.round(last.ms),
    kernel:m.hashes['ikernel-system'],engine:m.hashes['unkernel-system'],
    inputsUnchanged:m.inputsUnchanged??null,...trace};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  if(process.argv.length<3)throw Error('Supply one or more run directories with adjacent .log files');
  console.log(JSON.stringify(process.argv.slice(2).map(trial),null,2));
}
