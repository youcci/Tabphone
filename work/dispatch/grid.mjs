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
    const data=['dispatch/row.private','dispatch/leaf.private','Vetro/target/pixel-tests/target/wasm32-unknown-unknown/release/verify_pixels.wasm'].map(f=>fs.readFileSync(f).toString('base64'));
    const res=await page.evaluate(async([row,leaf,accelerated])=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40080000n;
      const n=65536;
      const image=new Uint8Array(0x390000),code=new Uint32Array(image.buffer);
      image.set(Uint8Array.fromBase64(row));image.set(Uint8Array.fromBase64(leaf),0x9000);
      const mov=(reg,n)=>0xd2a00000|((n>>>16)<<5)|reg;
      const setup=[mov(19,n),mov(20,0x40100000),mov(21,0x40200000),mov(22,0x40300000),mov(9,0x40400000),0x9100013f];
      const start=0xc10/4-setup.length;
      code.set(setup,start);
      code[0xc34/4]=0x14000000|((start-0xc34/4)&0x3ffffff);
      const src=code.subarray(0x80000/4,0xc0000/4),bg=code.subarray(0x180000/4,0x1c0000/4);
      for(let i=0;i<n;i++){
        src[i]=Math.imul(i,0x5ca7dcf3);
        bg[i]=Math.imul(i,0x9e3779b9);
      }
      const pc=address+BigInt(start*4);
      if(!m.loadRaw(address,image,pc))throw Error("loadRaw");
      m.setJit(8,1);
      const {instance:{exports:opt}}=await WebAssembly.instantiate(Uint8Array.fromBase64(accelerated));
      const ptr=opt.memory.grow(16)*65536;
      const words=new Uint32Array(opt.memory.buffer,ptr,n*3);
      words.set(src,n);
      const sets=[[],[]];
      for(let j=0;j<10;j++){
        const guest=()=>{
          const t=performance.now();
          const stop=m.run(48*n+setup.length+1);
          if(stop!=='Budget')throw Error(stop);
          if(j>=3)sets[0].push(performance.now()-t);
        };
        const fast=()=>{
          words.set(bg);
          const t=performance.now();
          opt.luma(ptr);
          if(j>=3)sets[1].push(performance.now()-t);
        };
        if(j%2){fast();guest();}else{guest();fast();}
        const regs=m.registersText();
        if(parseInt(regs.match(/pc\s+([0-9a-f]+)/)[1],16)!==Number(pc))throw Error(regs.slice(0,84));
        const a=m.readPhys(0x40300000n,n*4);
        const b=new Uint8Array(opt.memory.buffer,ptr,n*4);
        for(let i=0;i<b.length;i++)if(a[i]!==b[i])throw Error('mismatch '+i+' '+a[i]+' '+b[i]);
      }
      return {check:n,medians:sets.map(x=>x.sort((a,b)=>a-b)[3]),sets};
    },data);
    console.log(JSON.stringify(res));
    await page.close();
  }
}finally{await browser.close()}
