// SPDX-License-Identifier: AGPL-3.0-only
// Only used during the first, unconnected system start. Never interpolate
// across a suspended tab, missing sample, busy relay or counter reset.
export function quietStartup(){
  let samples=[],disabled=false;
  return row=>{
    if(disabled)return false;
    const {ms,relay:r,io,jit,gpu,frames,input}=row;
    if(frames||input||!Number.isFinite(ms)||ms<0||ms>34000){
      disabled=true;
      return false;
    }
    if(ms<17500)return false;
    const data=[io?.reads,jit?.attempts,gpu?.submissions,r?.serial];
    if(!data.every(x=>Number.isSafeInteger(x)&&x>0)||r.active!==false||
       [r.clients,r.queues,r.buffers,r.fences,r.waiters,r.displayWaits,r.staged,r.op].some(x=>x!==0)){
      disabled=true;
      return false;
    }
    const last=samples.at(-1);
    if(last&&(ms-last.ms<1500||ms-last.ms>2500||
       data.some((value,i)=>value<last.data[i]||i>=2&&value!==last.data[i]))){
      disabled=true;
      return false;
    }
    samples.push({ms,data});
    if(samples.length<6)return false;
    const first=samples.shift();
    if(ms-first.ms<9750||ms-first.ms>11000||data[0]-first.data[0]>64||
       data[1]-first.data[1]>96)return false;
    disabled=true;
    return true;
  };
}

// Keep the normal monitor responsible for Metal readbacks, launchd's
// early-boot marker, terminal states and the retry limit. Also require a
// prior regular status sample, including the actual guest bytes read.
export function earlyStatus(anchor,status){
  if(!anchor||!status||![anchor.time,anchor.read,anchor.compiled,anchor.relay,
      status.time,status.read,status.compiled,status.relay].every(x=>Number.isSafeInteger(x)&&x>0))
    return false;
  return status.time>=27&&status.time<=35&&status.time-anchor.time>=9&&
    status.time-anchor.time<=18&&anchor.relay===status.relay&&
    status.read>=anchor.read&&status.read-anchor.read<=24&&
    status.compiled>=anchor.compiled&&status.compiled-anchor.compiled<=192&&
    status.failed===0&&status.posted===0&&status.sent===0&&status.updates===0;
}
