// The Wasm coordinator owns a single immutable command until the next take.
// Transfer just the surface snapshot, never the VM's shared linear memory.
export function readSwap(wasm,panel,coalesce=false){
  const at=wasm.vetro_swap_take(+coalesce)>>>0;
  if(!at)return;
  const memory=wasm.memory.buffer;
  const header=new DataView(memory,at,32);
  const [opcode,swap,surface,w,h,stride,half,len]=
    Array.from({length:8},(_,i)=>header.getUint32(i*4,true));
  const bpp=half?8:4;
  if(opcode!==5||!surface||!w||!h||w>4096||h>4096||half>1||
     stride<w*bpp||stride%bpp||len!==stride*(h-1)+w*bpp||len>32*1024*1024)
    throw Error('Invalid IOSurface swap');
  const pixels=panel.spare?.byteLength===len?panel.spare:new ArrayBuffer(len);
  panel.spare=null;
  new Uint8Array(pixels).set(new Uint8Array(memory,at+32,len));
  return {type:'frame',command:'SwapEnd',swap,surface,w,h,stride,
    format:half?'rgba16float':'bgra8unorm',pixels};
}
