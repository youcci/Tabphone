// SPDX-License-Identifier: AGPL-3.0-only
// Short local comparison. The first display event is not a Home Screen pass.
import {chromium} from 'playwright-core';
import {windowCounters} from './report-kw.mjs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {statSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';

process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const pairs=Number(process.argv[2]||3),out=resolve(process.argv[3]||'tmp/early.json');
assert.ok(Number.isInteger(pairs)&&pairs>=1&&pairs<=12);
const files=['rootfs.img','data.img'].map(f=>resolve('../inputs',f));
const stat=()=>files.map(f=>{const s=statSync(f);return [s.size,s.mtimeMs];});
const before=stat(),rows=[];
const limit=Number(process.env.LAB_EARLY_MS||45000);
assert.ok(Number.isSafeInteger(limit)&&limit>=25000&&limit<=180000);
const broadcast=process.argv.includes('--broadcast');
const single=process.argv.includes('--trial-only');
if(single)assert.ok(broadcast&&pairs===1,'Only a single broadcast trial can be requested');
if(broadcast) {
  assert.equal(process.env.LAB_TELEMETRY,'1');
  assert.equal(process.env.LAB_CLOCK_DIVISOR,'1');
  assert.equal(process.env.LAB_FAST,'1');
  assert.notEqual(process.env.LAB_RECOVER,'1');
  assert.ok(limit>=42000);
}
const variants=[];
async function trial({url,hashes,variant},i){
  const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true,timeout:140000});
  try{
    const page=await browser.newPage();
    const errors=[],counts=[];
    if(broadcast)page.on('console',message=>{
      const text=message.text();
      if(text.startsWith('LABCPU '))counts.push(JSON.parse(text.slice(7)));
    });
    page.on('pageerror',()=>errors.push('page'));
    page.on('request',req=>{if(!req.url().startsWith(url)||req.method()!=='GET')errors.push('request');});
    await page.addInitScript(()=>{
      let line='',partial='';
      const s=window.labEarly={};
      document.addEventListener('click',e=>{
        if(e.target.id==='start')s.origin=performance.now();
      },true);
      window.Worker=class extends window.Worker{
        constructor(...args){
          super(...args);
          this.addEventListener('message',({data:{type,value}})=>{
            const elapsed=Math.round(performance.now()-s.origin);
            if(type==='sample'&&value.label==='metal')s.glass=value.detail.readbacks.length;
            if(type==='boot'){
              if(s.launch!==undefined){
                (s.retried??=[]).push({launch:s.launch,early:s.early,samples:s.samples,lateProcesses:s.lateProcesses});
                delete s.early;delete s.samples;delete s.lateProcesses;delete s.tasks;
                line=partial='';
              }
              s.launch=elapsed;
            }
            if(type==='tty'){
              const lines=(partial+value).split('\n');
              partial=lines.pop().slice(-256);
              for(const line of lines){
                const match=line.match(/^(EARLYTASK|EARLYPROC|STARTPROC) ([A-Z]) ([A-Za-z0-9-]+) ([-_A-Za-z0-9?]+)\s*$/);
                if(!match)continue;
                const key=match.slice(2).join(' ');
                const label=match[1]==='EARLYTASK'?'tasks':match[1]==='EARLYPROC'?'lateProcesses':'processes';
                const counts=s[label]??={};
                counts[key]=(counts[key]??0)+1;
              }
              line=(line+value).slice(-4096);
              if(line.includes('Early boot complete'))s.early??=elapsed;
              if(line.includes('ikernel: panel link on'))s.listen??=elapsed;
            }
            if(type==='panel')s.connected??=elapsed;
            if(type==='frame')s.frame??=elapsed;
            if(type==='stats'){
              const {cores,read,relay,updates,failed,compiled}=value;
              (s.samples??=[]).push({elapsed,cores,read,relay,updates,failed,compiled});
            }
            if(type==='error')s.failure=true;
          });
        }
      };
    });
    await page.goto(url);
    await page.setInputFiles('#files',files);
    await page.selectOption('#mode','boot');
    await page.click('#start');
    await page.waitForFunction(({ms,broadcast})=>{
      const s=window.labEarly;
      return (!broadcast&&s.connected&&s.frame&&Number(document.querySelector('#screen').dataset.frames)>0)||
        s.failure||performance.now()-s.origin>=ms||
        document.querySelector('#status').textContent==='Run failed';
    },{ms:limit,broadcast},{timeout:limit+15000});
    const result=await page.evaluate(()=>{
      const {origin,...data}=window.labEarly;
      const canvas=document.querySelector('#screen');
      return {...data,webgpu:canvas.dataset.backend==='WebGPU',
        shown:Number(canvas.dataset.frames||0),elapsed:Math.round(performance.now()-origin)};
    });
    if(broadcast&&!result.failure){
      const first=counts.find(x=>x.cpu.cpus===8);
      assert.ok(first,'All eight CPUs must be ready');
      const sample=windowCounters(counts,first.at+5000,first.at+35000,8);
      assert.ok(sample&&sample.elapsedMs>=29000,'Missing complete 30 s counter window');
      const {retired,compiledInsns,decoded,revalidated,walkX,victims,broadcast:remote}=sample.counts;
      assert.ok((variant==='bstats')===(remote.checks>0));
      if(remote.checks)assert.ok(Math.abs(remote.overflow+remote.missing-victims.retireAll)<=10);
      result.cpu={engine:hashes['unkernel-system'],elapsedMs:sample.elapsedMs,samples:sample.samples,
        retired,compiledInsns,decoded,revalidated,walkX,retireAll:victims.retireAll,
        localInvalidations:victims.icInvalidate,remote};
    }
    const pass=!!(result.glass===18&&result.connected&&result.frame&&result.shown&&result.webgpu&&!result.failure);
    if(await page.isEnabled('#stop'))await page.click('#stop');
    assert.deepEqual(errors,[]);
    assert.deepEqual(stat(),before);
    const row={variant,run:i,browser:browser.version(),kernel:hashes['ikernel-system'],pass,...result};
    console.log(variant,i,pass?'ok':'failed',result.connected,result.frame,result.samples?.at(-1)?.relay);
    rows.push(row);
    writeFileSync(out,JSON.stringify({limit,pairs:single?0:pairs,inputsUnchanged:true,rows},null,2)+'\n');
  }finally{await browser.close();}
}
try{
  const modes=broadcast?[['stats','0'],['bstats','0']]:[['baseline','0'],['foreground','1']];
  for(const [variant,flag] of modes){
    if(broadcast)process.env.LAB_ENGINE=variant;
    process.env.LAB_FOREGROUND=flag;
    const {serve,guestVersion,systemCPUs,visitor}=await import('./server.mjs?start='+variant);
    assert.equal(guestVersion,'0.3.1');assert.equal(systemCPUs,8);assert.ok(!visitor);
    variants.push({variant,...await serve()});
  }
  if(broadcast){
    assert.notEqual(variants[0].hashes['unkernel-system'],variants[1].hashes['unkernel-system']);
    assert.equal(variants[0].hashes['ikernel-system'],variants[1].hashes['ikernel-system']);
  }else assert.notEqual(variants[0].hashes['ikernel-system'],variants[1].hashes['ikernel-system']);
  if(single)variants[0].server.close();
  if(single)variants.shift();
  writeFileSync(out,'{"rows":[]}\n',{flag:'wx'});
  for(let i=0;i<pairs;i++){
    for(const v of i%2?[...variants].reverse():variants)await trial(v,i+1);
  }
  if(rows.some(r=>!r.pass))process.exitCode=1;
}finally{for(const {server} of variants)server.close();}
