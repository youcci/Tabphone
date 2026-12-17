// SPDX-License-Identifier: AGPL-3.0-only
// A matched comparison of unkernel's A64 interpreter microbenchmarks in
// Chromium. Run without --jit to isolate runOps. With --jit use the
// pinned browser host and retain generated module counts and sizes.
// Browser WebAssembly compilation stays enabled. No system images needed.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {median} from './client.mjs';
import assert from 'node:assert/strict';

const [left,right,file]=process.argv.slice(2);
if(!left||!right||!file)throw Error('Use two harness directories and a new output file');
const read=(dir,name)=>readFileSync(resolve(dir,name));
const windows=process.argv.includes('--windows'),pages=process.argv.includes('--pages');
if(windows&&pages)throw Error('Choose a single benchmark suite');
const tasks=pages?[['pages128'],['pages1024'],['pages3072']]:windows?[['still'],['window'],['stream']]:
  [['bench','1000000','2','25'],['kbench','mem','3'],['kbench','fib','29'],
   ['kbench','fp','4'],['kbench','sha','1'],['kbench','interp','3'],['stack']];
if(process.argv.includes('--compare'))tasks.push(['compare']);
const guestJIT=process.argv.includes('--jit'),moduleName=guestJIT?'jit.wasm':'interpreter.wasm';
const regions=process.argv.includes('--regions');
const dispatch=process.argv.includes('--dispatch');
const isolated=process.argv.includes('--isolated');
if(isolated&&!dispatch)throw Error('Use --isolated with --dispatch');
if(dispatch){
  if(pages||windows)throw Error('Use --dispatch with the general suite');
  tasks.push(['dispatch8'],['dispatch64'],['dispatch1024'],['colliding'],['separate']);
  if(isolated)tasks.push(['isolatedConflict'],['isolatedSeparate']);
}
if(regions){
  if(!guestJIT||windows||pages)throw Error('Use --regions with --jit on the general suite');
  tasks.push(['neighbors'],['departing']);
}
const files=new Map([['base',read(left,moduleName)],['trial',read(right,moduleName)]]);
if(guestJIT){
  const result=await build({entryPoints:['vendor/js/core/jit.ts'],bundle:true,format:'esm',write:false});
  files.set('jit.js',Buffer.from(result.outputFiles[0].contents));
}
// Both interpreters receive the very same array for each guest. Rebuilding
// an ELF under a different directory can change its debug information.
for(const name of new Set(tasks.map(([id])=>id+'.elf')))files.set(name,read(left,name));
const hashes=Object.fromEntries([...files].map(([key,data])=>[key,createHash('sha256').update(data).digest('hex')]));
assert.notEqual(hashes.base,hashes.trial);
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
  const page=await browser.newPage();
  const origin='http://127.0.0.1:31001/';
  const headers={'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'};
  await page.route('**/*',async r=>{
    const url=r.request().url();
    if(url===origin)return r.fulfill({body:'<!doctype html><title>Interpreter benchmark</title>',contentType:'text/html',headers});
    const body=url.startsWith(origin)&&files.get(url.slice(origin.length));
    if(!body)return r.abort();
    await r.fulfill({body,headers,contentType:url.endsWith('.js')?'text/javascript':'application/octet-stream'});
  });
  await page.goto(origin);
  const runs=await page.evaluate(async ({guestJIT,windows,pages,tasks})=>{
    if(!crossOriginIsolated)throw Error('Missing isolated context');
    const JitHost=guestJIT?(await import('./jit.js')).JitHost:null;
    const read=async n=>new Uint8Array(await (await fetch(n)).arrayBuffer());
    const make=async key=>{
      let out='',err='';
      const decoder=new TextDecoder();
      const jit=guestJIT?new JitHost({memory:()=>instance.exports.memory,memory64:()=>true}):null;
      const {instance}=await WebAssembly.instantiate(await read(key),{
        env:{host_now_ns:()=>performance.now()*1e6,host_write(fd,p,n){
          const s=decoder.decode(new Uint8Array(instance.exports.memory.buffer,Number(p),Number(n)));
          if(fd===2)err+=s;else out+=s;
        }},
        unkernel:jit?.imports()??{kw_host_jit_caps:()=>0,kw_host_jit_free(){},kw_host_jit_compile(){throw Error('Unexpected guest JIT');}}
      });
      const e=instance.exports;
      jit?.attach(e);
      return (elf,args)=>{
        err=out='';
        const before=jit&&{...jit.stats};
        const argv=new TextEncoder().encode(args.join('\0')+'\0');
        const size=argv.length+elf.length;
        const dst=new Uint8Array(e.memory.buffer,Number(e.kwh_buf(BigInt(size))),size);
        dst.set(elf);dst.set(argv,elf.length);
        const status=e.kwh_run(BigInt(elf.length),BigInt(argv.length),1);
        const match=/instret=(\d+) .*MIPS=([\d.]+)/.exec(err);
        if(status||!match||!out.trim())throw Error('Failed harness '+status+': '+err.slice(-200));
        if(jit&&(jit.stats.failed||jit.stats.refused||jit.stats.compiled===before.compiled))
          throw Error('JIT failure or no compiled work for '+args);
        const code=jit?{modules:jit.stats.compiled-before.compiled,bytes:jit.stats.bytes-before.bytes}:undefined;
        return {instructions:Number(match[1]),mips:Number(match[2]),checksum:out.trim(),code};
      };
    };
    const fns=[await make('base'),await make('trial')];
    const guests={};
    for(const [name] of tasks)guests[name]??=await read(name+'.elf');
    const records=[];
    for(const args of tasks){
      const guest=guests[args[0]],samples=[],compiled=[];
      let sum,insns;
      for(let rep=-2;rep<6;rep++){
        const pair=[],metadata=[];
        for(const i of rep%2?[1,0]:[0,1]){
          const {instructions,mips,checksum,code}=fns[i](guest,args);
          if(args[0]==='compare'&&checksum!=='116391936')throw Error('Incorrect comparison sum');
          if(args[0]==='stack'&&checksum!=='57671680')throw Error('Incorrect register sum');
          if(args[0]==='neighbors'&&checksum!=='26542080')throw Error('Incorrect repeated call sum');
          if(args[0]==='departing'&&checksum!=='19169280')throw Error('Incorrect early call sum');
          if(args[0].startsWith('dispatch')&&checksum!==String(524288*(Number(args[0].slice(8))+21)))
            throw Error('Incorrect dispatch checksum');
          if(['colliding','separate','isolatedConflict','isolatedSeparate'].includes(args[0])&&checksum!==String(15*(524288*3+2048*7)))
            throw Error('Incorrect conflict checksum');
          if(pages&&checksum!==String(393216*(Number(args[0].slice(5))+11)))throw Error('Incorrect page sum');
          if(windows&&checksum!==(args[0]==='still'?'1620836352':'1621622784'))throw Error('Incorrect dispatch sum');
          sum??=checksum;insns??=instructions;
          if(sum!==checksum||insns!==instructions||!(mips>0))throw Error('Unequal work for '+args);
          pair[i]=mips;
          if(code)metadata[i]=code;
        }
        if(rep>=0)samples.push(pair);
        if(rep>=0&&guestJIT)compiled.push(metadata);
      }
      records.push({args,instructions:insns,checksum:sum,mips:samples,compiled:guestJIT?compiled:undefined});
    }
    return records;
  },{guestJIT,windows,pages,tasks});
  for(const record of runs){
    const base=median(record.mips.map(p=>p[0])),trial=median(record.mips.map(p=>p[1]));
    Object.assign(record,{base,trial,pairedMedianPercent:+(100*(median(record.mips.map(([a,b])=>b/a))-1)).toFixed(2)});
    console.log(record.args.join(' '),base,trial,record.pairedMedianPercent);
  }
  writeFileSync(file,JSON.stringify({browser:browser.version(),hashes,guestJIT,regions:regions||undefined,dispatch:dispatch||undefined,isolated:isolated||undefined,
    warmupPairs:2,measuredPairs:6,order:'alternating, baseline first in pair one',runs},null,2)+'\n',{flag:'wx'});
}finally{await browser.close();}
