// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {adapter} from './adapter.mjs';
import {quietStartup,earlyStatus} from './early-retry.mjs';
import {replayEarly} from './report-early-retry.mjs';

const row=i=>({ms:18000+2000*i,relay:{serial:502,active:false,op:0,clients:0,queues:0,
  buffers:0,fences:0,waiters:0,displayWaits:0,staged:0},gpu:{submissions:30},
  jit:{attempts:3600+10*i},io:{reads:7500+8*i}});
const anchor={time:17,read:2450,compiled:3373,relay:502};
const healthy={...anchor,time:28,compiled:3460,read:2458,posted:0,sent:0,failed:0,updates:0};

test('replay distinguishes a late presentation, a timeout and a reset',()=>{
  const rows=Array.from({length:20},(_,i)=>row(i-8));
  assert.deepEqual(replayEarly(rows,true),{outcome:'displayTimeout',firstFramePollMs:null,quietMs:28000});
  assert.equal(replayEarly(rows,false).outcome,'noRecordedFrame');
  assert.equal(replayEarly(rows.concat(rows),true),null);
  rows[18].frames=1;
  assert.deepEqual(replayEarly(rows,false),{outcome:'presented',firstFramePollMs:38000,quietMs:28000});
  rows[9].relay.clients=1;
  assert.equal(replayEarly(rows,false).quietMs,null);
});

test('only six consecutive quiet readings can trigger one early observation',()=>{
  const check=quietStartup(),observations=[];
  for(let i=-6;i<=10;i++)if(check(row(i)))observations.push(i);
  assert.deepEqual(observations,[5]);
  for(const change of [r=>r.relay.clients=1,r=>r.relay.serial++,r=>r.relay.active=true,
      r=>r.relay.waiters++,r=>r.io.reads+=1000,r=>r.gpu.submissions++,r=>delete r.relay.queues,
      r=>r.jit.attempts-=100,r=>r.ms+=1000,r=>r.input={},r=>r.frames=1]){
    const monitor=quietStartup();
    for(let i=0;i<10;i++){
      const sample=row(i);
      if(i===2)change(sample);
      assert.equal(monitor(sample),false);
    }
  }
});
test('early observations require the previous regular health counters',()=>{
  assert.ok(earlyStatus(anchor,healthy));
  assert.equal(earlyStatus(null,healthy),false);
  for(const override of [{time:25},{time:38},{compiled:0},{compiled:3700},{read:2449},{read:2475},
    {posted:1},{sent:1},{failed:1},{updates:1},{relay:501},{relay:null}])
    assert.equal(earlyStatus(anchor,{...healthy,...override}),false);
});
test('the bundled guard keeps all original startup exclusions and the retry limit',async()=>{
  const before=process.env.LAB_QUICK_RETRY;
  let result;
  try{
    process.env.LAB_QUICK_RETRY='1';
    result=await build({entryPoints:[fileURLToPath(new URL('./startup-retry.mjs',import.meta.url))],
      bundle:true,format:'esm',write:false,plugins:[adapter]});
  }finally{
    if(before===undefined)delete process.env.LAB_QUICK_RETRY;
    else process.env.LAB_QUICK_RETRY=before;
  }
  const {bootMonitor,recoverBoot}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
  const probe={type:'sample',value:{label:'metal',detail:{readbacks:Array(18)}}};
  const early={type:'tty',value:'Early boot complete'},boot={type:'boot'};
  const initial={type:'stats',value:{...healthy,...anchor}},event={type:'quiet-start',value:healthy};
  const ready=[probe,boot,early,initial];
  const observes=sequence=>{
    const monitor=bootMonitor();
    for(const entry of sequence)assert.equal(monitor(entry),false);
    return monitor(event);
  };
  assert.equal(observes(ready),true);
  for(const skip of ready)assert.equal(observes(ready.filter(e=>e!==skip)),false);
  for(const stop of [{type:'frame'},{type:'power'},{type:'panel'},{type:'refused'},{type:'saved'},
    {type:'error'},{type:'tty',value:'panel link on'},{type:'gpu',value:'pipeline rejected'},
    {type:'stats',value:{...healthy,updates:1}}])assert.equal(observes([...ready,stop]),false);
  const attempts=[];
  await assert.rejects(recoverBoot(async(send,n)=>{
    attempts.push(n);
    ready.forEach(e=>send(e));send(event);
  },()=>{},new AbortController().signal),/two cold starts/);
  assert.deepEqual(attempts,[1,2]);
});
