// Each ARM worker can have at most one synchronous vImage operation in
// flight. The GPU sees only a packed source pair, never guest memory.
export const MAX_PIXELS=1024*1024;
export const CONTROL=16, OFF=-1, IDLE=0, REQUEST=1, DONE=2;

export function makeSlot(){
  return new SharedArrayBuffer(CONTROL + 8*MAX_PIXELS);
}

export function blendImport(memory,slot){
  if(!slot)return ()=>0;
  const control=new Int32Array(slot,0,CONTROL/4);
  return (ptr,pixels,expand=0)=>{
    if(pixels<1||pixels>MAX_PIXELS||Atomics.load(control,0)===OFF)return 0;
    const start=performance.now();
    const bytes=pixels*4;
    const input=new Uint8Array(memory().buffer,ptr>>>0,expand?bytes:bytes*2);
    const pair=new Uint8Array(slot,CONTROL,input.length);
    pair.set(expand?input.subarray(0,bytes/2):input);
    Atomics.store(control,2,expand);
    Atomics.store(control,1,pixels);
    const was=Atomics.compareExchange(control,0,IDLE,REQUEST);
    if(was===DONE){
      if(Atomics.compareExchange(control,0,DONE,REQUEST)!==DONE)return 0;
    }else if(was!==IDLE)return 0;
    Atomics.notify(control,0);
    // A backgrounded tab, GPU error or a stopped display must never hold
    // up the VM. Retire this slot on timeout so late results cannot race.
    Atomics.wait(control,0,REQUEST,150);
    if(Atomics.load(control,0)!==DONE){
      Atomics.store(control,0,OFF);
      Atomics.notify(control,0);
      return 0;
    }
    input.set(pair.subarray(0,bytes));
    return Math.max(1,Math.round((performance.now()-start)*1000));
  };
}
