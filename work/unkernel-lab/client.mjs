// SPDX-License-Identifier: AGPL-3.0-only
import {recoverBoot} from './startup-retry.mjs';
export function platformIssue(system,env=globalThis,backend='unkernel'){
  if(!env.isSecureContext)return 'Open this site over HTTPS or on localhost.';
  if(!env.crossOriginIsolated||typeof env.SharedArrayBuffer!=='function')
    return 'Shared memory is unavailable. The site host must enable COOP and COEP headers.';
  if(!env.navigator?.gpu)return 'WebGPU is unavailable. Use a recent desktop Chromium browser with hardware acceleration.';
  if(backend==='unkernel'&&(!env.WebAssembly?.Suspending||!env.WebAssembly.promising))
    return 'This browser lacks WebAssembly JSPI. Use a recent 64-bit desktop Chromium browser.';
  if(system&&typeof env.Atomics?.waitAsync!=='function')
    return 'CPU workers require Atomics.waitAsync. Update your browser to run the system.';
  return '';
}
export async function runGuest(files,opts,notify,signal){
  if(typeof LAB_RECOVER!=='undefined'&&LAB_RECOVER&&opts.system&&opts.backend==='unkernel'&&
     !opts.alternate&&!opts.bootAttempt&&!opts.resumeSaved)
    return recoverBoot((send,bootAttempt)=>runGuest(files,{...opts,bootAttempt},send,signal),notify,signal);
  const issue=platformIssue(opts.system,globalThis,opts.backend);
  if(issue)throw Error(issue);
  const binaries={};
  const assets=[opts.backend,'ikernel','kit','record','compiler','probe',...(opts.system?['kwbox','astc']:['foundation'])];
  await Promise.all(assets.map(async key=>{
    const customSystem=opts.system&&(LAB_FAST||LAB_PROFILE);
    const path=opts.system&&key==='unkernel'&&LAB_SMP_BUILD?'unkernel-system':
      key!=='ikernel'?key:opts.alternate?'ikernel-alt':customSystem?'ikernel-system':key;
    const res=await fetch('./'+path,{signal});
    if(!res.ok)throw Error('Missing local asset '+key);
    binaries[key===opts.backend?'kernel':key]=new Uint8Array(await res.arrayBuffer());
  }));
  signal.throwIfAborted();
  const worker=new Worker(opts.system&&LAB_DIAGNOSTIC?'./diagnostic.js':'./worker.js',{type:'module'});
  const {createOffscreen,...workerOpts}=opts;
  const off=createOffscreen?createOffscreen(worker):null;
  const samples=[];
  let startTime;
  const input=data=>worker.postMessage({...data,type:'input'});
  let abort,timer;
  try{
    return await new Promise((resolve,reject)=>{
      abort=()=>reject(signal.reason);
      signal.addEventListener('abort',abort,{once:true});
      if(!opts.system)timer=setTimeout(()=>reject(Error('Benchmark timeout')),120000);
      worker.onerror=e=>reject(Error(e.message));
      worker.onmessage=({data})=>{
        try{
          if(data.type==='error')throw Error(data.value);
          if(data.type==='start')startTime=data.time;
          if(data.type==='shell')samples.push({label:'shell',ms:data.time-startTime});
          if(data.type==='sample')samples.push(data.value);
          notify(data,input);
          if(data.type==='done')resolve({backend:opts.backend,samples});
        }catch(e){reject(e);}
      };
      const transfer=Object.values(binaries).map(b=>b.buffer);
      if(off?.offscreen)transfer.push(off.offscreen);
      worker.postMessage({...workerOpts,binaries,files,...(off?.offscreen?{offscreen:off.offscreen}:{})},transfer);
      off?.observe?.();
    });
  }finally{
    signal.removeEventListener('abort',abort);
    clearTimeout(timer);
    off?.cleanup?.();
    worker.terminate();
  }
}
export function median(values){
  const a=values.slice().sort((x,y)=>x-y), n=a.length;
  if(!n||!a.every(x=>Number.isFinite(x)&&x>=0))throw Error('Bad measurement');
  return (a[(n-1)>>1]+a[n>>1])/2;
}
export function summary(run){
  const all=label=>run.samples.filter(s=>s.label===label).map(s=>s.ms);
  const df=all('df'),vm=all('vm_stat');
  return {shell:all('shell')[0],first:df[0],df:median(df.slice(1)),vm:median(vm.slice(1)),foundation:all('foundation')[0],metal:all('metal')[0]};
}
