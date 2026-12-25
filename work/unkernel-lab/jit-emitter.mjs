// SPDX-License-Identifier: AGPL-3.0-only
// Host side of jit-emitter.wasm (jit-emitter.zig, LAB_OFFVCPU_EMIT=1): turns a
// region descriptor from a vCPU into the module that vCPU would have emitted.
// The protocol is in kw-v26-emitter.py.
//
// Wiring. Keys, deduplication, OPFS records and broadcasts stay as they are,
// on the bytes the vCPU sent, which are now descriptors:
//  - caps: add CAP_EMIT. The vCPU then sends descriptors with flag REGION.
//  - modules.mjs, compileOrDefer: a cached or asynchronous compile takes a
//    descriptor like a module. Where it would call `new WebAssembly.Module`,
//    decline instead (kw_host_jit_compile returns -1): the vCPU calls again
//    with the module itself. Decline as well until the worker is ready and
//    has reported `stamp` equal to stampOf(descriptor).
//  - jit-worker.mjs: wrap the bytes in toModule() where they enter
//    WebAssembly.compile or mergeWasmModules, and nowhere else.
export const CAP_EMIT=2048,REGION=4;

const host={unkernel:{kw_host_jit_caps:()=>0,kw_host_jit_compile:()=>-1,kw_host_jit_free(){}}};
const limit=65024; // the vCPU's buffer

export const isRegion=bytes=>bytes[0]===0x4b; // "KJR2"; a module starts with 0
export const stampOf=region=>new DataView(region.buffer,region.byteOffset).getUint32(4,true);

export function createEmitter(module){
  const {emit,input,output,stamp,memory}=new WebAssembly.Instance(module,host).exports;
  // The emitter never grows its memory, so these stay valid.
  const heap=new Uint8Array(memory.buffer),from=input()>>>0,to=output()>>>0;
  const toModule=bytes=>{
    if(!isRegion(bytes))return bytes;
    let length=0;
    if(bytes.length<=limit){
      heap.set(bytes,from);
      length=emit(bytes.length)>>>0;
    }
    if(!length)throw Error('Damaged region, or from another engine build');
    return heap.slice(to,to+length);
  };
  return {toModule,stamp:stamp()>>>0};
}
