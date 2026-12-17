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
    const data=['curve/program','curve/parity/target/wasm32-unknown-unknown/release/curveparity.wasm'].map(f=>fs.readFileSync(f).toString('base64'));
    const res=await page.evaluate(async([prog,accelerated])=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40080000n;
      if(!m.loadRaw(address,Uint8Array.fromBase64(prog),address))throw Error("loadRaw");
      m.setJit(8,1);
      const {instance:{exports:opt}}=await WebAssembly.instantiate(Uint8Array.fromBase64(accelerated));
      const ptr=opt.allocate();
      const sets=[[],[]];
      const check=opt.verify();
      if(check!==351744)throw Error('fresh and cached parity');
      const regs=()=>m.registersText().slice(0,220);
      for(let j=0;j<10;j++){
        const guest=()=>{
          const t=performance.now();
          const stop=m.run(11208225);
          if(stop!=='Budget')throw Error(stop+regs());
          if(j>=3)sets[0].push(performance.now()-t);
        };
        const fast=()=>{
          const t=performance.now();opt.grid(ptr);
          if(j>=3)sets[1].push(performance.now()-t);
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
