// SPDX-License-Identifier: AGPL-3.0-only
// Only measures matching on a hot code cache in real Chromium. No guest
// throughput or application launch times are inferred from this result.
import {chromium} from 'playwright-core';
import {staticOrigin} from './static-test.mjs';
import {mkdtempSync,writeFileSync,copyFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {median} from './client.mjs';
import assert from 'node:assert/strict';

const tmp=mkdtempSync(join(tmpdir(),'tabphone-lookup-'));
let browser,origin;
try{
  writeFileSync(join(tmp,'index.html'),'<!doctype html><title>Lookup</title>');
  writeFileSync(join(tmp,'_headers'),'/*\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp\n');
  for(const name of ['bytes','words'])copyFileSync(new URL('./modules.mjs',import.meta.url),join(tmp,name+'.js'));
  origin=await staticOrigin(tmp);
  browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
  const page=await browser.newPage();
  await page.goto(origin.url);
  const runs=await page.evaluate(async()=>{
    const modes=['bytes','words'];
    const modules={};
    const bytes=Array.from({length:64},(_,i)=>{
      const size=8000+i;
      const b=new Uint8Array(11+size);
      b.set([0,97,115,109,1,0,0,0,0,128|(size&127),size>>7,0]);
      for(let j=12;j<b.length;j++)b[j]=(i*59+j*47)&255;
      return b;
    });
    for(const mode of modes){
      const api=modules[mode]=await import('./'+mode+'.js');
      api.beginModules(1024*1024,false,mode==='words');
      for(const b of bytes)api.compile(b);
    }
    const runs=[];
    for(let i=0;i<7;i++){
      const row={};
      for(const mode of i%2?[...modes].reverse():modes){
        const api=modules[mode];
        const before=api.moduleStats(1);
        const t=performance.now();
        for(let j=0;j<8192;j++)api.compile(bytes[j&63]);
        row[mode]=performance.now()-t;
        if(api.moduleStats(1).hits-before.hits!==8192)throw Error('cache miss');
      }
      runs.push(row);
    }
    return runs;
  });
  const samples=runs.slice(1);
  const old=median(samples.map(t=>t.bytes)),next=median(samples.map(t=>t.words));
  assert(old>0&&next>0);
  console.log(JSON.stringify({version:browser.version(),lookups:8192,entries:64,rounds:samples,
    medianMs:{bytes:old,words:next},ratio:old/next},null,2));
}finally{
  await browser?.close();
  origin?.server.close();
  rmSync(tmp,{recursive:true,force:true});
}
