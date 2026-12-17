// Each ARM worker can have at most one synchronous image operation in
// flight. The GPU sees only packed samples, never guest memory.
export const MAX_PIXELS=1024*1024;
export const CONTROL=16, OFF=-1, IDLE=0, REQUEST=1, DONE=2;

// Slots carry output words. PACK returns two halves per word and
// SAMPLE consumes four source pixels plus a pair of fractions per word.
// MATRIX counts RGBAh pixels. The input starts with the five coefficient
// vectors and the output ends with one status word per pixel.
export const OVER=0,EXPAND=1,SAMPLE=2,PACK=3,MASK=4,MATRIX=5,TINT=6,SAMPLE_HALF=7,MERGE_TABLE=8,LUMA_TABLE=9;
// A single bounded enum, with no guest address, output or readback.
export const MATERIAL=10;
export const disabledBit=op=>op===MATRIX?1:op===TINT?2:op===SAMPLE_HALF?4:op===MERGE_TABLE?8:op===LUMA_TABLE?16:0;
export function sizes(op,n){
  if(!Number.isInteger(n)||n<1||n>MAX_PIXELS)return;
  switch(op){
    case MATERIAL:if(n===1)return {input:4,output:0}; break;
    case OVER: case PACK:return {input:n*8,output:n*4};
    case EXPAND:return {input:n*2,output:n*4};
    case SAMPLE: case MASK:return n<=4096?{input:n*20,output:n*4}:undefined;
    case SAMPLE_HALF:if(n<=4096)return {input:n*36,output:n*4}; break;
    case LUMA_TABLE:if(n===65536)return {input:4,output:n*4}; break;
    case MERGE_TABLE:if(n===65536)return {input:4,output:n*16}; break;
    case TINT:if(n<=4096)return {input:80+n*4,output:n*8}; break;
    case MATRIX:if(n<=128*128)return {input:40+n*8,output:n*12};
  }
}
export function makeSlot(){
  return new SharedArrayBuffer(CONTROL + 8*MAX_PIXELS);
}

export function blendImport(memory,slot){
  if(!slot)return ()=>0;
  const control=new Int32Array(slot,0,CONTROL/4);
  return (ptr,pixels,op=OVER)=>{
    const dims=sizes(op,pixels);
    if(!dims||Atomics.load(control,0)===OFF||(disabledBit(op)&Atomics.load(control,3)))return 0;
    const start=performance.now();
    const bytes=dims.output;
    const input=new Uint8Array(memory().buffer,ptr>>>0,Math.max(dims.input,bytes));
    const pair=new Uint8Array(slot,CONTROL,input.length);
    pair.set(input.subarray(0,dims.input));
    if(dims.input%4)pair.fill(0,dims.input,dims.input+2);
    Atomics.store(control,2,op);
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
    if(disabledBit(op)&Atomics.load(control,3))return 0;
    input.set(pair.subarray(0,bytes));
    return Math.max(1,Math.round((performance.now()-start)*1000));
  };
}
