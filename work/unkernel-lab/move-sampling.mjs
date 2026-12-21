// SPDX-License-Identifier: AGPL-3.0-only
// Only for the physical single-pointer input path. Deliver the first move
// immediately. While the next one is due, keep the latest actual sample
// and its original time. Never interpolate points or lose gesture edges.
export function sampleMoves(input,hz,{now=()=>performance.now(),later=setTimeout,cancel=clearTimeout}={}){
  if(![15,20,30].includes(hz))throw Error('Unsupported motion sample rate');
  let pending,timer,next=0;
  function flush(){
    if(timer!==undefined)cancel(timer);
    timer=undefined;
    if(!pending)return;
    const event=pending;
    pending=undefined;
    next=now()+1000/hz;
    input(event);
  }
  function push(event){
    if(event.phase!==1||event.swipe||event.key||event.delay!==undefined){
      flush();
      next=0;
      input(event);
      return;
    }
    pending=event;
    const left=next-now();
    if(left<=0)flush();
    else if(timer===undefined)timer=later(flush,Math.ceil(left));
  }
  push.idle=()=>!pending&&input.idle();
  return push;
}

// Let each new guest picture release one pending move. While the guest
// is busy, preserve corners and bound both distance and time between
// moves. Only real input samples with their original times are sent.
export function frameMoves(input,{now=()=>performance.now(),later=setTimeout,cancel=clearTimeout,maxSilenceMs=80}={}){
  let pending,timer,previous,deadline;
  function flush(){
    if(timer!==undefined)cancel(timer);
    timer=undefined;
    if(!pending)return;
    previous=pending;
    pending=undefined;
    deadline=now()+maxSilenceMs;
    input(previous);
  }
  function push(event){
    if(event.phase!==1||event.swipe||event.key||event.delay!==undefined||
      !Number.isFinite(event.x)||!Number.isFinite(event.y)){
      flush();
      previous=undefined;
      input(event);
      return;
    }
    if(pending){
      const dx=pending.x-previous.x,dy=pending.y-previous.y;
      const ux=event.x-pending.x,uy=event.y-pending.y;
      if((ux||uy)&&dx*ux+dy*uy<=0)flush();
    }
    pending=event;
    if(!previous||Math.abs(event.x-previous.x)>=.075||Math.abs(event.y-previous.y)>=.075)
      return flush();
    const left=deadline-now();
    if(left<=0)flush();
    else if(timer===undefined)timer=later(flush,Math.ceil(left));
  }
  push.frame=flush;
  push.idle=()=>!pending&&input.idle();
  return push;
}

// Test-only worker hook. Select a new policy between contacts.
// A pending release or move keeps the prior policy until the queue drains.
export function compareMoves(input,report,allowFrames=false){
  let active=input;
  const push=event=>{
    const display=allowFrames&&event.trialHz==='display';
    if(event.phase===0&&(display||[0,15,20,30].includes(event.trialHz))){
      if(!active.idle())throw Error('Motion policy changed during pending input');
      active=display?frameMoves(input):event.trialHz?sampleMoves(input,event.trialHz):input;
      report(event.trialHz);
    }
    active(event);
  };
  if(allowFrames)push.frame=()=>active.frame?.();
  push.idle=()=>active.idle();
  return push;
}
