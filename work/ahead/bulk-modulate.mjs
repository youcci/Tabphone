// Check ARM64 exception registers and unprivileged copies without guest files.
// Each launch runs real ARM instructions in the Wasm engine from the HTML.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

const {outputFiles:[code]}=await build({entryPoints:[fileURLToPath(new URL('../Vetro/web/node/vetro.mjs',import.meta.url))],
  bundle:true,format:'iife',globalName:'Emulator',external:['node:*'],write:false,define:{'import.meta.url':'self.location.href'}});
const browser=await chromium.launch({chromiumSandbox:true,channel:process.env.CHROME?undefined:'chromium',executablePath:process.env.CHROME||undefined});
try{
  const args=process.argv.slice(2);
  for(const name of args.length?args:['Tabphone.html']){
    const page=await browser.newPage();
    await page.goto(pathToFileURL(name).href);
    await page.addScriptTag({content:code.text});
    const fs=await import('node:fs');
    const data=['ahead/modulate.bin','Vetro/target/pixel-tests/target/wasm32-unknown-unknown/release/verify_pixels.wasm'].map(f=>fs.readFileSync(f).toString('base64'));
    const res=await page.evaluate(async([prog,accelerated])=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40080000n;
      if(!m.loadRaw(address,Uint8Array.fromBase64(prog),address))throw Error("loadRaw");
      m.setJit(8,1);
      const {instance:{exports:opt}}=await WebAssembly.instantiate(Uint8Array.fromBase64(accelerated));
      const ptr=opt.memory.grow(16)*65536;
      const inputs=Uint8Array.fromBase64(prog).subarray(8192+262144);
      const dst=new Uint8Array(opt.memory.buffer,ptr,inputs.length);
      dst.set(inputs);
      const sets=[[],[]];
      const check='modulate';
      
      const regs=()=>m.registersText().slice(0,220);
      for(let j=0;j<10;j++){
        const guest=()=>{
          const t=performance.now();
          const stop=m.run(64*1114127);
          if(stop!=='Budget')throw Error(stop+regs());
          if(j>=3)sets[0].push((performance.now()-t)/64);
        };
        const fast=()=>{
          const t=performance.now();
          for(let k=0;k<64;k++){
             dst.set(inputs.subarray(0,262144));
             opt.colors(ptr,65536,0xf2e6f2f2,0);
          }
          if(j>=3)sets[1].push((performance.now()-t)/64);
        };
        if(j%2){fast();guest();}else{guest();fast();}
        if(!/pc\s+0000000040080000/.test(regs()))throw Error(regs());
        const a=m.readPhys(address+8192n,262144);
        const b=new Uint8Array(opt.memory.buffer,ptr,262144);
        for(let i=0;i<b.length;i++)if(a[i]!==b[i])throw Error('mismatch '+i+' '+a[i]+' '+b[i]+' '+regs());
      }
      return {check,medians:sets.map(x=>x.sort((a,b)=>a-b)[3]),sets};
    },data);
    console.log(JSON.stringify(res));
    await page.close();
  }
}finally{await browser.close()}
