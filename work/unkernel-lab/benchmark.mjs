// SPDX-License-Identifier: AGPL-3.0-only
// Playwright supplies only file handles and collects the in-worker clock.
import {chromium} from 'playwright-core';
import {serve,guestVersion,jitBudget} from './server.mjs';
import {summary,median} from './client.mjs';
import {statSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {cpus,platform,arch} from 'node:os';
import assert from 'node:assert/strict';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const pairs=Number(process.argv[2]||6), output=process.argv[3]||'results.json';
assert(Number.isInteger(pairs)&&pairs>=1&&pairs<=30);
const files=['Image','rootfs.img','data.img'].map(f=>resolve('../inputs',f));
const stamps=()=>files.map(f=>{const s=statSync(f);return [s.size,s.mtimeMs];});
const before=stamps();
const layout=process.argv.includes('--layout');
const compareJit=process.argv.includes('--jit')||layout;
if(layout)assert(!process.argv.includes('--jit'),'Benchmark one variable at a time');
if(compareJit&&!layout)assert.notEqual(jitBudget,131072,'Use LAB_JIT_BUDGET=65536, 32768 or 262144');
const selected=await serve(layout?{v2:true}:undefined);
const {hashes}=selected;
const stock=compareJit?await serve(layout?{v2:false}:{budget:131072}):null;
let browser;
try{
  browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
  const runs=[],backends=compareJit?['stock','tuned']:['unkernel','vetro'];
  const report={browser:browser.version(),host:[platform(),arch(),cpus()[0].model],
    guestVersion,jitBudget,hashes,bytes:before.map(s=>s[0]),workers:1,ramMiB:2048,pairs,rounds:6,runs};
  if(layout)report.layout={stock:'v1',tuned:'v2'};
  let reference;
  for(let i=0;i<pairs;i++){
    for(const variant of i%2?[...backends].reverse():backends){
      const backend=compareJit?'unkernel':variant;
      const {url}=variant==='stock'?stock:selected;
      const page=await browser.newPage();
      const errors=[];
      if(process.env.TRACE)page.on('console',m=>console.log(m.text()));
      page.on('pageerror',err=>errors.push(err.message));
      page.on('request',req=>{if(!req.url().startsWith(url)||req.method()!=='GET')errors.push('Unexpected request');});
      try{
        await page.goto(url);
        await page.setInputFiles('#files',files);
        const run=await page.evaluate(async opts=>{
          const {runGuest}=await import('./client.js');
          return runGuest([...document.querySelector('#files').files],opts,d=>{if(opts.trace)console.log(d.value)},new AbortController().signal);
        },{backend,trace:!!process.env.TRACE,rounds:report.rounds,system:false});
        assert.deepEqual(errors,[]);
        assert.deepEqual(stamps(),before);
        const detail=run.samples.find(s=>s.label==='metal').detail;
        reference??=detail;
        assert.deepEqual(detail,reference);
        assert.equal(run.samples.filter(s=>s.label==='df').length,report.rounds);
        assert.equal(run.samples.filter(s=>s.label==='vm_stat').length,report.rounds);
        run.variant=variant;
        run.times=summary(run);
        runs.push(run);
        console.log(i+1,variant,JSON.stringify(run.times));
      }finally{await page.close();}
    }
  }
  report.medians={};
  for(const key of Object.keys(runs[0].times)){
    const [u,v]=backends.map(name=>median(runs.filter(r=>r.variant===name).map(r=>r.times[key])));
    report.medians[key]=compareJit?{stock:u,tuned:v,speedup:u/v}:{unkernel:u,vetro:v,ratio:v/u};
  }
  report.foundationMilestones={};
  for(const name of backends){
    const phases=runs.filter(r=>r.variant===name).map(r=>r.samples.find(s=>s.label==='foundation').detail);
    report.foundationMilestones[name]=Object.fromEntries(
      Object.keys(phases[0]).map(k=>[k,median(phases.map(p=>p[k]))]));
  }
  report.inputsUnchanged=true;
  console.table(report.medians);
  console.table(report.foundationMilestones);
  writeFileSync(output,JSON.stringify(report,null,2)+'\n');
}finally{
  await browser?.close();
  selected.server.close();
  stock?.server.close();
}
