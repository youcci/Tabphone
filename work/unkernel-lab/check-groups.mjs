// SPDX-License-Identifier: AGPL-3.0-only
// Exercise the real Blob and FileReaderSync path in a dedicated worker.
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {adapter} from './adapter.mjs';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
process.env.LAB_GROUP_IO='1';
process.env.LAB_PARALLEL_IO='1';
async function exercise(){
  const c=128*1024,bytes=new Uint8Array(41*c+4096);
  for(let i=0;i<bytes.length;i++)bytes[i]=(i*71+(i>>>9)+(i>>>17))%251;
  const disk=new File([bytes],'synthetic'),reader=new FileReaderSync(),stats={};
  let short=false,reads=0;
  const disks=new LocalDisks([null,null,disk],b=>{
    reads++;
    const data=new Uint8Array(reader.readAsArrayBuffer(b));
    return short?data.subarray(1):data;
  },2);
  const device=block(disks,2,disk.size);
  parallelReads(device,disks,2,stats,false);
  const verify=(r,n)=>{if(!r)throw Error('Failed '+n);};
  const matches=(a,p)=>a.every((v,i)=>v===bytes[p+i]);
  const offsets=[20*c+9,4*c-9,11*c,4*c+12,disk.size-300,0];
  const outputs=offsets.map(()=>new Uint8Array(300));
  const pending=outputs.map((v,i)=>device.read(offsets[i],[v.subarray(0,39),v.subarray(39)]));
  const edit=new Uint8Array(4096).fill(222);
  device.write(4*c,[edit]);
  const current=new Uint8Array(4096);
  device.read(4*c,[current]);
  verify(current.every(v=>v===222),'overlay');
  await Promise.all(pending);
  verify(reads===1&&stats.groupedSlices===6&&stats.joined===1,'group');
  verify(outputs.every((v,i)=>matches(v,offsets[i])),'disjoint bytes');
  verify(disks.cache.size<=2,'eviction');
  short=true;
  const bad=[new Uint8Array(8).fill(3),new Uint8Array(5).fill(3)];
  const request=()=>bad.map((a,i)=>device.read(c*(24+i),[a]));
  const failures=await Promise.allSettled(request());
  verify(failures.every(f=>f.status==='rejected'&&f.reason.message==='Short grouped file read'),'short read');
  verify(bad.every(a=>a.every(v=>v===3)),'no partial writes');
  short=false;
  await Promise.all(request());
  verify(bad.every((a,i)=>matches(a,c*(24+i))),'retry');
  const large=groupedDisk(disk,b=>new Uint8Array(reader.readAsArrayBuffer(b)),stats);
  const parts=await Promise.all([0,8,16,24,32].map(i=>large.slice(i*c,(i+8)*c).arrayBuffer()));
  verify(parts.every((b,i)=>matches(new Uint8Array(b),i*8*c)),'group cap');
  for(const [a,b] of [[-1,2],[2,1],[0,33*c],[0,NaN],[disk.size,disk.size+1]]){
    let ok=false;
    try{large.slice(a,b);}catch(e){ok=e.message==='Invalid grouped file range';}
    verify(ok,'range checks');
  }
  return {reads,groups:stats.groups,slices:stats.groupedSlices,peak:stats.maxGroupBytes};
}
const {outputFiles:[code]}=await build({stdin:{resolveDir:process.cwd(),
  contents:`import {LocalDisks} from '../Vetro/web/node/page-disk.mjs';
    import {parallelReads,block} from './disks.mjs';
    import {groupedDisk} from './group-reads.mjs';
    (${exercise})().then(v=>postMessage(v),e=>postMessage({failure:String(e)}));`},
  plugins:[adapter],bundle:true,format:'iife',write:false});
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
  const page=await browser.newPage();
  await page.goto(import.meta.url);
  const result=await page.evaluate(async code=>{
    const url=URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
    const worker=new Worker(url);
    try{return await new Promise((resolve,reject)=>{
      worker.onmessage=e=>resolve(e.data);
      worker.onerror=e=>reject(Error(e.message));
      setTimeout(()=>reject(Error('group test timed out')),10000);
    });}finally{worker.terminate();URL.revokeObjectURL(url);}
  },code.text);
  assert.deepEqual(result,{reads:3,groups:4,slices:13,peak:4194304});
  console.log(JSON.stringify({browser:browser.version(),...result}));
}finally{await browser.close();}
