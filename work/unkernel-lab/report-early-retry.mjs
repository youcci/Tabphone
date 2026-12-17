// SPDX-License-Identifier: AGPL-3.0-only
// Replay the worker's quiet-period test on private lab telemetry. Older
// captures lack per-tick disk byte and handshake state, so this cannot
// prove the full recovery monitor would have restarted the guest.
import {readFileSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {quietStartup} from './early-retry.mjs';

export function replayEarly(rows,timeout){
  if(rows.length<1||rows[0].ms>3500||!rows[0].relay||!rows[0].jit||
     rows.at(-1).ms<35000||rows.some((r,i)=>!Number.isFinite(r.ms)||(i&&r.ms<=rows[i-1].ms)))
    return null;
  const first=rows.find(r=>r.frames>0),trigger=rows.find(quietStartup());
  return {outcome:first?'presented':timeout?'displayTimeout':'noRecordedFrame',
    firstFramePollMs:first?Math.round(first.ms):null,quietMs:trigger?Math.round(trigger.ms):null};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const groups={},records=[];
  let excluded=0;
  for(const path of process.argv.slice(2)){
    const file=resolve(path,'telemetry.jsonl');
    if(!existsSync(file)){excluded++;continue;}
    const rows=readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));
    const failure=resolve(path,'failure.json');
    const item=replayEarly(rows,existsSync(failure)&&JSON.parse(readFileSync(failure,'utf8')).reason===
      'Timed out waiting for the guest display service');
    if(!item){excluded++;continue;}
    records.push(item);
    const g=groups[item.outcome]??={records:0,quiet:0};
    g.records++;if(item.quietMs!==null)g.quiet++;
  }
  if(!records.length)throw Error('Provide trial directories with continuous startup telemetry');
  console.log(JSON.stringify({notes:['Worker-side quiet period only. The live guard also requires the guest handshake, no display, no input, and minimal growth in disk bytes and JIT counters since a regular status update.',
    'Retrospective selection, including development trials. No recorded frame can include user cancellation or another error. First frame times are the first positive telemetry polls.',
    'Excluded counts directories without the required counters or duration, late starts and clock resets including repeated launches.'],
    groups,excluded,records},null,2));
}
