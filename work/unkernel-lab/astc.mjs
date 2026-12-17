// SPDX-License-Identifier: AGPL-3.0-only
// The decoder owns its own WASM memory and has no access to the guest.
// The caller consumes the output immediately, before the next decode.
export function astcDecoder(bytes){
  let module,api;
  return (source,w,h,pitch,block=4)=>{
    try{
      module??=new WebAssembly.Module(bytes);
      api??=new WebAssembly.Instance(module).exports;
      const start=api.reserve(source.length);
      if(!start)throw Error('ASTC input size');
      new Uint8Array(api.memory.buffer,start,source.length).set(source);
      const ptr=api.decode(w,h,pitch,block);
      if(!ptr)throw Error('Invalid ASTC LDR blocks or pitch');
      return new Uint8Array(api.memory.buffer,ptr,Math.ceil(w/64)*256*h);
    }catch(error){
      api=undefined;
      throw error;
    }
  };
}
