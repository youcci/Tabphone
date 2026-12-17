import {quartzLibrary} from './quartz-library.mjs';

self.onmessage=async({data:{file,wasm}})=>{
  try{
    const [{instance},bytes]=await Promise.all([WebAssembly.instantiate(wasm),quartzLibrary(file)]);
    const api=instance.exports,addr=api.reserve(bytes.length);
    if(!addr)throw Error();
    new Uint8Array(api.memory.buffer,addr,bytes.length).set(bytes);
    const source=[];
    for(let i=0;i<4;i++){
      const n=api.compile(i);
      if(n>0&&n<=262144){
        source[i]=new TextDecoder().decode(new Uint8Array(api.memory.buffer,api.result(),n));
      }
    }
    if(!source.length)throw Error();
    self.postMessage({source});
  }catch{self.postMessage({source:null});}
  self.close();
};
