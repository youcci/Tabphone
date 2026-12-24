// SPDX-License-Identifier: AGPL-3.0-only
// Playwright test only. Sample the dedicated workers in its private Chromium
// process. Keep aggregate counts only, never raw profiles, URLs or stacks.
const total=a=>a.reduce((n,k)=>n+k,0);
function classify(frame){
  const n=frame.functionName||'';
  if(frame.url?.startsWith('wasm:')){
    if(/^wasm-function\[\d+\]$/.test(n))return 'WASM dynamic';
    if(n==='user_mode_loop'||n==='kw_run')return process.env.LAB_CDP_SPLIT_LOOP==='1'?n:'WASM execution loop';
    if(n==='kw_secondary_entry')return 'WASM secondary entry';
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

export function compress(samples){
  const reasons=new Map();
  let hit=0,ms=0;
  for(const p of samples){
    ms+=Math.round((p.endTime-p.startTime)/1000);
    for(const node of p.nodes){
      if(!node.hitCount)continue;
      const key=classify(node.callFrame);
      hit+=node.hitCount;
      reasons.set(key,(reasons.get(key)||0)+node.hitCount);
    }
  }
  return {workers:samples.length,ms,hits:hit,samples:total(samples.map(p=>p.samples.length)),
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
    const workers=(await c.send('Target.getTargets')).targetInfos.filter(t=>
      t.type==='worker'&&(t.url===origin+'worker.js'||t.url===origin+'web-cpu-entry.js'));
    if(workers.length!==expected)throw Error('CPU worker count '+workers.length+' differs from '+expected);
    sessions=await Promise.all(workers.map(async t=>{
      const {sessionId:s}=await c.send('Target.attachToTarget',{targetId:t.targetId,flatten:false});
      await send(s,'enable');
      await send(s,'setSamplingInterval',{interval:1500});
      return {s,main:t.url===origin+'worker.js'};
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
      const first=samples.find((_,i)=>sessions[i].main);
      const others=samples.filter(p=>p!==first);
      record({label:active,intervalUs:1500,main:compress([first]),secondary:compress(others),all:compress(samples)});
      active=null;
    },
    async close(){
      await this.stop();
      if(sessions)await Promise.all(sessions.map(({s})=>c.send('Target.detachFromTarget',{sessionId:s})));
      await c.detach();
    }
  };
}
