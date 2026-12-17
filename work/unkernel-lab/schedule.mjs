// SPDX-License-Identifier: AGPL-3.0-only
// Read the diagnostic kernel's bounded scheduling trace on CPU 0. Timestamps
// are from the same monotonic clock that the browser gives all virtual CPUs.
// The worker replaces Linux task IDs with local aliases before any logging.
export const dispatchCapacity=32768,dispatchMagic=0x54505332;
const stride=8;

export function dispatchReader(buffer,address){
  if(!(buffer instanceof SharedArrayBuffer)||!Number.isSafeInteger(address)||address<0||address%4)
    throw Error('Invalid scheduler memory');
  const words=new Uint32Array(buffer,address,4+dispatchCapacity*stride);
  if(words[0]!==dispatchMagic||words[1]!==dispatchCapacity||words[2]!==stride)
    throw Error('Unexpected scheduler record layout');
  let first=0;
  const tasks=new Map();
  return function read(){
    const end=Atomics.load(words,3);
    if(end<first||end-first>dispatchCapacity)throw Error('Scheduler log overrun');
    let i=first;
    const events=[];
    for(;i<end;i++){
      const p=4+(i%dispatchCapacity)*stride;
      if(Atomics.load(words,p)!==i+1)break; // reserved, not published yet
      const tag=words[p+1],ns=words[p+2]+words[p+3]*4294967296,id=words[p+4];
      const retired=words[p+6]+words[p+7]*4294967296;
      if(Atomics.load(words,p)!==i+1)throw Error('Scheduler record overwritten');
      if(!id||!Number.isSafeInteger(ns)||!ns||!Number.isSafeInteger(retired))throw Error('Invalid scheduler record');
      if(!tasks.has(id))tasks.set(id,tasks.size+1);
      events.push([ns,tag,tasks.get(id),retired]);
    }
    if(Atomics.load(words,3)-first>dispatchCapacity)throw Error('Scheduler log overrun during read');
    const result={first,events,unpublished:end-i};
    first=i;
    return result;
  };
}

export function watchDispatch(kernel,address){
  const epoch=performance.timeOrigin-kernel.wasi.monoOffset;
  let read;
  const timer=setInterval(()=>{
    try{
      if(epoch!==performance.timeOrigin-kernel.wasi.monoOffset)throw Error('Scheduler clock changed');
      read??=dispatchReader(kernel.memory.buffer,address);
      const at=performance.timeOrigin+performance.now();
      console.log('LABSCHED '+JSON.stringify({epoch,at,...read()}));
    }catch(error){
      clearInterval(timer);
      console.log('LABSCHED '+JSON.stringify({error:error.message}));
    }
  },150);
}
