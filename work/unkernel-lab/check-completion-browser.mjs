// SPDX-License-Identifier: AGPL-3.0-only
// Alternate fresh Chromium sessions. Stop after the pre-boot GPU test and
// the first telemetry sample covering it. No Home Screen timing here.
import {chromium} from 'playwright-core';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {statSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const pairs=Number(process.argv[2]||2),out=resolve(process.argv[3]||'tmp/completions.json');
assert.ok(Number.isInteger(pairs)&&pairs>=1&&pairs<=12);
const files=['rootfs.img','data.img'].map(f=>resolve('../inputs',f));
const stat=()=>files.map(f=>{const s=statSync(f);return [s.size,s.mtimeMs];});
const before=stat(),rows=[],variants=[];
let reference;
async function trial({url,combined,hashes},run){
  const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true,timeout:60000});
  try{
    const page=await browser.newPage();
    const errors=[];
    page.on('pageerror',()=>errors.push('page'));
    page.on('request',req=>{if(!req.url().startsWith(url)||req.method()!=='GET')errors.push('request');});
    await page.addInitScript(()=>{
      window.Worker=class extends window.Worker{
        constructor(...args){
          super(...args);
          this.addEventListener('message',({data:{type,value}})=>{
            if(type==='sample'&&value.label==='metal')window.checked=value;
            if(type==='error')window.failed=true;
          });
        }
      };
    });
    await page.goto(url);
    await page.setInputFiles('#files',files);
    await page.selectOption('#mode','boot');
    await page.click('#start');
    await page.waitForFunction(()=>window.checked||window.failed||document.querySelector('#status').textContent==='Run failed',null,{timeout:35000});
    const result=await page.evaluate(()=>window.checked);
    if(!result)throw Error('Metal check failed. '+(await page.textContent('#log')).slice(-380));
    const {ms,detail:{readbacks}}=result;
    assert.equal(readbacks.length,18);
    reference??=readbacks;
    assert.deepEqual(readbacks,reference);
    const msg=await page.waitForEvent('console',{predicate:m=>m.text().startsWith('LABMETRICS '),timeout:9000});
    const {gpu,relay}=JSON.parse(msg.text().slice(11));
    assert.ok(gpu.submissions>=28&&gpu.transfers);
    assert.ok(!gpu.scanout?.presents,'Telemetry must precede display activity');
    assert.equal(!!gpu.combinedCompletions,combined);
    if(combined)assert.ok(gpu.combinedWakes>0);
    await page.click('#stop');
    await page.waitForFunction(()=>document.querySelector('#status').textContent==='Stopped');
    assert.deepEqual(errors,[]);assert.deepEqual(stat(),before);
    const transfers={};
    for(const [name,{count,ms}] of Object.entries(gpu.transfers))
      transfers[combined&&name==='other'?'complete':name]={count,ms:Number(ms.toFixed(3))};
    const row={combined,run,browser:browser.version(),kit:hashes.kit,engine:hashes['unkernel-system']||hashes.unkernel,
      kernel:hashes['ikernel-system'],probeMs:Math.round(ms*100)/100,readbacks:readbacks.length,
      submissions:gpu.submissions,packets:relay.serial,completions:gpu.combinedCompletions||0,wakes:gpu.combinedWakes||0,transfers};
    console.log(run,combined?'combined':'regular',row.probeMs,row.submissions,row.packets,row.completions,row.wakes);
    rows.push(row);
    writeFileSync(out,JSON.stringify({pairs,inputsUnchanged:true,readbacksMatched:true,rows},null,2)+'\n');
  }finally{await browser.close();}
}
try{
  assert.equal(process.env.LAB_TELEMETRY,'1');
  assert.equal(process.env.LAB_TIMELINE,'1');
  assert.equal(process.env.LAB_CLOCK_DIVISOR,'1');
  for(const combined of [false,true]){
    process.env.LAB_COMPLETIONS=combined?'1':'0';
    const {serve,guestVersion,systemCPUs,visitor}=await import('./server.mjs?combined='+combined);
    assert.equal(guestVersion,'0.3.1');assert.equal(systemCPUs,8);assert.ok(!visitor);
    variants.push({combined,...await serve()});
  }
  assert.notEqual(variants[0].hashes.kit,variants[1].hashes.kit);
  for(const [key,value] of Object.entries(variants[0].hashes))if(key!=='kit')assert.equal(value,variants[1].hashes[key]);
  writeFileSync(out,'{"rows":[]}\n',{flag:'wx'});
  for(let i=0;i<pairs;i++)for(const v of i%2?[...variants].reverse():variants)await trial(v,i+1);
}finally{for(const {server} of variants)server.close();}
