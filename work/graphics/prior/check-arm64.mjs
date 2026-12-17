// Isolate the ARM64 exception register path. No guest files are needed.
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
    const result=await page.evaluate(async()=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40080000n;
      const words=new Uint32Array([
        0x910007de, // add x30,x30,#1
        0xd518c01e, // msr vbar_el1,x30
        0xd518601e, // msr far_el1,x30
        0xd518521e, // msr esr_el1,x30
        0xd538c003, // mrs x3,vbar_el1
        0xd5386004, // mrs x4,far_el1
        0xd5385205, // mrs x5,esr_el1
        0x17fffff9  // b #-28
      ]);
      if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
      m.setJit(8,1);
      const start=m.steps;
      const samples=[];
      for(let i=0;i<8;i++){
        const t=performance.now();
        const stop=m.run(2_000_008);
        if(stop!=='Budget')throw Error(stop);
        if(i>0)samples.push(performance.now()-t);
      }
      samples.sort((a,b)=>a-b);
      return {elapsed:samples[3],count:Number(m.steps-start),regs:m.registersText().slice(0,320)};
    });
    assert.equal(result.count,16_000_064);
    assert.match(result.regs,/pc\s+0000000040080000/);
    assert.match(result.regs,/x3\s+00000000001e8480/);
    assert.match(result.regs,/x4\s+00000000001e8488/);
    assert.match(result.regs,/x5\s+00000000001e8488/);
    console.log(name,'EL1 register loop passed. Median time per 2,000,008 instructions',result.elapsed.toFixed(2),'ms');
    await page.close();
  }
}finally{await browser.close();}
