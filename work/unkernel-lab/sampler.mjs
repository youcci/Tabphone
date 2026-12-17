// SPDX-License-Identifier: AGPL-3.0-only
// Unkernel's kw_prof sampling interface. Only set the tick bit. Don't wake
// an idle CPU or accumulate catch-up ticks when the browser is busy.
self.onmessage=({data:d})=>{
  const memory=new Int32Array(d.buffer),control=new Int32Array(d.ctl);
  const flag=1<<d.bit;
  const timer=setInterval(()=>{
    if(Atomics.load(control,0))return clearInterval(timer);
    for(let i=0;i<d.cpus;i++){
      const address=i?(Atomics.load(memory,(d.words>>>2)+i)>>>0):d.irq0;
      if(!address)continue;
      Atomics.add(control,1+i,1);
      if(Atomics.or(memory,address>>>2,flag)&flag)Atomics.add(control,1+d.cpus+i,1);
    }
  },d.periodMs);
};
