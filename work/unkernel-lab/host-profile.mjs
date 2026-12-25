// SPDX-License-Identifier: AGPL-3.0-only
// Playwright test only. Sample the dedicated workers in its private Chromium
// process. Keep aggregate counts only, never raw profiles, URLs or stacks.
const total=a=>a.reduce((n,k)=>n+k,0);
function classify(frame){
  const n=frame.functionName||'';
  if(frame.url?.startsWith('wasm:')){
    if(/^wasm-function\[\d+\]$/.test(n))return 'WASM dynamic';
    if(n==='user_mode_loop'||n==='kw_run')return process.env.LAB_CDP_SPLIT_LOOP==='1'?n:'WASM execution loop';
    if(n.startsWith('js-to-wasm:'))return 'WASM boundary';
    if(/^(?:\.L)?(?:emu|a64)\./.test(n))return n.replace(/^\.L/,'').split('(')[0].slice(0,82);
    if(process.env.LAB_CDP_KERNEL_NAMES==='1'&&n)return 'kernel:'+n.slice(0,64);
    return 'WASM kernel';
  }
  if(n==='(idle)'||n==='(program)'||n==='(garbage collector)')return n;
  if(n==='readAsArrayBuffer')return 'FileReaderSync';
  if(/^(?:compile|compileModule|kw_host_jit_compile|new WebAssembly.Module)$/.test(n))return 'JS compile';
  return 'JS and browser';
}

// Chrome reports self hits, often on an unnamed helper below the idle loop.
// The secondary entry also wraps *active* guest work. Stop at an execution
// boundary before walking any farther up to that entry.
function secondaryIdle(node,parents){
  const wasm=node.callFrame.url?.startsWith('wasm:');
  let unnamed=false;
  for(let p=node;p;p=parents.get(p.id)){
    const n=p.callFrame.functionName||'';
    if(/memory\.atomic\.wait32|^(?:cpu_startup_entry|do_idle|arch_cpu_idle)$/.test(n))return true;
    // An unnamed Wasm helper below an explicit wait is idle. The same
    // function name below the secondary entry alone can be generated code.
    if(n.startsWith('wasm-function['))unnamed=true;
    if(n==='kw_secondary_entry'||n==='kw_secondary_resume')return p===node||(wasm&&!unnamed);
    if(/^(?:user_mode_loop|kw_run|(?:\.L)?(?:emu|a64)\.|kw_host_jit_compile)/.test(n))return false;
    if(p.id===undefined)break;
  }
  return false;
}

export function compress(samples){
  const reasons=new Map();
  let hit=0,ms=0;
  for(const p of samples){
    ms+=Math.round((p.endTime-p.startTime)/1000);
    const parents=new Map();
    for(const node of p.nodes)for(const child of node.children??[])parents.set(child,node);
    for(const node of p.nodes){
      if(!node.hitCount)continue;
      const key=secondaryIdle(node,parents)?'WASM secondary idle':classify(node.callFrame);
      hit+=node.hitCount;
      reasons.set(key,(reasons.get(key)||0)+node.hitCount);
    }
  }
  return {workers:samples.length,ms,hits:hit,samples:total(samples.map(p=>p.samples?.length??0)),
    leaves:Object.fromEntries([...reasons].sort((a,b)=>b[1]-a[1]))};
}

export async function workerSampler(browser,origin,expected,record){
  const c=await browser.newBrowserCDPSession();
  const waits=new Map();
  let id=0,sessions,active;
  c.on('Target.receivedMessageFromTarget',({sessionId,message})=>{
    const data=JSON.parse(message),w=waits.get(data.id);
    if(w&&w.session===sessionId)w.resolve(data);
  });
  async function send(session,method,params={}){
    const seq=++id;
    let timer;
    const answer=new Promise((resolve,reject)=>{
      waits.set(seq,{session,resolve});
      timer=setTimeout(()=>reject(Error(method+' timeout')),15000);
    });
    try{
      const data=(await Promise.all([answer,c.send('Target.sendMessageToTarget',{
        sessionId:session,message:JSON.stringify({id:seq,method:'Profiler.'+method,params})
      })]))[0];
      if(data.error)throw Error(method+' failed: '+data.error.message);
      return data.result;
    }finally{clearTimeout(timer);waits.delete(seq);}
  }
  async function prepare(){
    const targets=(await c.send('Target.getTargets')).targetInfos.filter(t=>t.type==='worker');
    const main=targets.filter(t=>t.url===origin+'worker.js');
    const secondary=targets.filter(t=>t.url===origin+'web-cpu-entry.js');
    const jit=process.env.LAB_CDP_JIT==='0'?[]:targets.filter(t=>t.url===origin+'jit-worker.js');
    if(main.length!==1||secondary.length!==expected-1)
      throw Error('Expected 1 main and '+(expected-1)+' secondary CPU workers, got '+main.length+' and '+secondary.length);
    sessions=await Promise.all([...main,...secondary,...jit].map(async t=>{
      const {sessionId:s}=await c.send('Target.attachToTarget',{targetId:t.targetId,flatten:false});
      await send(s,'enable');
      await send(s,'setSamplingInterval',{interval:1500});
      const cpu=/^unkernel-cpu(\d+)$/.exec(t.title);
      return {s,cpu:cpu?Number(cpu[1]):undefined};
    }));
  }
  return {
    async start(label){
      if(active)throw Error('Overlapping worker samples');
      if(!sessions)await prepare();
      await Promise.all(sessions.map(({s})=>send(s,'start')));
      active=label;
    },
    async stop(){
      if(!active)return;
      const samples=await Promise.all(sessions.map(async({s})=>(await send(s,'stop')).profile));
      // Session order stays constant across windows. JIT workers are separate
      // from the CPU-only 'all' used by hostReport.
      const cpus=samples.slice(0,expected),others=cpus.slice(1),jit=samples.slice(expected);
      const perWorker=(p,index)=>({index,...compress([p])});
      record({label:active,intervalUs:1500,main:compress([cpus[0]]),secondary:compress(others),
        secondaryWorkers:others.map((p,i)=>({...perWorker(p,i),cpu:sessions[i+1].cpu})),all:compress(cpus),
        ...(jit.length?{jitWorkers:jit.map(perWorker)}:{})});
      active=null;
    },
    async close(){
      await this.stop();
      if(sessions)await Promise.all(sessions.map(({s})=>c.send('Target.detachFromTarget',{sessionId:s})));
      await c.detach();
    }
  };
}
