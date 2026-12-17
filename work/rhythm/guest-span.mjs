import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
const raw=execFileSync('python3',['rhythm/guest-span.py'],{maxBuffer:3<<20});
const source=(await build({entryPoints:['Vetro/web/node/vetro.mjs'],bundle:true,format:'iife',globalName:'API',write:false,external:['node:*'],define:{'import.meta.url':'self.location.href'}})).outputFiles[0].text;
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
  const page=await browser.newPage();
  await page.goto(pathToFileURL('stretch/pulse.html').href);
  await page.addScriptTag({content:source});
  const result=await page.evaluate(async data=>{
    const {exports}=await API.instantiate(Uint8Array.fromBase64(document.getElementById('wasm').textContent));
    const vm=new API.Machine(exports,{cpus:1,ramSize:64n<<20n,devices:0});
    const addr=0x40080000n;
    const bytes=Uint8Array.fromBase64(data),v=new DataView(bytes.buffer);
    let pos=0x1a0000;
    if(!vm.loadRaw(addr,bytes.subarray(0,pos),addr))throw Error('loadRaw');
    vm.setJit(8,1);
    const status=vm.run(16000000);
    let total=0,mismatches=0,first;
    while(pos<bytes.length){
      const offset=v.getUint32(pos,true),n=v.getUint32(pos+4,true);pos+=8;
      const actual=vm.readPhys(addr+BigInt(offset),4*n);
      for(let i=0;i<actual.length;i++){
        if(actual[i]!==bytes[pos+i]){mismatches++;first??={offset,i,actual:actual[i],expected:bytes[pos+i]};}
      }
      pos+=4*n;total+=n;
    }
    return {status,total,mismatches,first,regs:vm.registersText().slice(825,1060)};
  },raw.toString('base64'));
  console.log(result);assert.equal(result.mismatches,0);
}finally{await browser.close()}
