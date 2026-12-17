import {CONTROL,OFF} from '../Vetro/web/node/blend.mjs';

// Never start a second listener once the slots have been handed off.
// Before handoff, the display's existing device can handle all work.
export function computeWorker(slots,report,fallback){
  const script=document.getElementById('compute');
  if(!script||!globalThis.crossOriginIsolated)return fallback();
  let worker,started=false,closed=false;
  function close(){
    if(closed)return;
    closed=true;
    worker?.terminate();
    if(started)for(const slot of slots){
      const c=new Int32Array(slot,0,CONTROL/4);
      Atomics.store(c,0,OFF);
      Atomics.notify(c,0);
    }
  }
  function failed(){
    if(closed)return;
    close();
    if(!started)fallback();
  }
  try{
    const url=URL.createObjectURL(new Blob([atob(script.textContent)],{type:'text/javascript'}));
    try{worker=new Worker(url,{name:'QuartzCore compute'});}finally{URL.revokeObjectURL(url);}
    worker.onerror=event=>{event.preventDefault();failed();};
    worker.onmessage=({data})=>{
      if(closed)return;
      if(data==='ready'){
        try{
          worker.postMessage(slots);
          started=true;
        }catch{failed();}
      }else if(data==='unavailable'||data==='lost')failed();
      else report(data.counts,data.pixels);
    };
  }catch{close();return fallback();}
  return {close};
}
