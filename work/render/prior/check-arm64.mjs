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
    // Change the low table base between groups of unprivileged loads and
    // stores. MMU-off identity mapping makes the expected sums independent
    // of the table contents. Each outer iteration retires 100 instructions.
    const copy=await page.evaluate(async()=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40080000n;
      const words=new Uint32Array([
        0x10008009, // adr x9, .+4096
        0xd2800001, // mov x1,#0
        0xd2800004, // mov x4,#0
        0xd282000a, // mov x10,#4096
        0xd280000b, // mov x11,#0
        0xca0a016b, // eor x11,x11,x10
        0xd518200b, // msr ttbr0_el1,x11
        0xd2800203, // mov x3,#16
        0x91000421, // add x1,x1,#1
        0xf8000921, // sttr x1,[x9]
        0xf8400922, // ldtr x2,[x9]
        0x8b020084, // add x4,x4,x2
        0xd1000463, // sub x3,x3,#1
        0xb5ffff63, // cbnz x3,.-20
        0x17fffff7  // b .-36
      ]);
      if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
      m.setJit(8,1);
      const start=m.steps;
      const samples=[];
      for(let i=0;i<8;i++){
        const t=performance.now();
        const stop=m.run(2_000_000+(i===0?5:0));
        if(stop!=='Budget')throw Error(stop);
        if(i>0)samples.push(performance.now()-t);
      }
      samples.sort((a,b)=>a-b);
      const stats=m.jitStats();
      return {elapsed:samples[3],count:Number(m.steps-start),regs:m.registersText().slice(0,320),
        jitSteps:stats.jitSteps,loads:stats.hostLds,stores:stats.hostSts};
    });
    assert.equal(copy.count,16_000_005);
    assert.ok(copy.jitSteps>15_900_000);
    // One slow access of each type per group after the table switch.
    // In a multi-build comparison only require this of the last build.
    if(!args.length || name===args.at(-1)){
      assert.equal(copy.loads,160_000);
      assert.equal(copy.stores,160_000);
    }
    assert.match(copy.regs,/pc\s+0000000040080014/);
    const n=2_560_000n;
    for(const [reg,expected] of [[1,n],[2,n],[3,0n],[4,n*(n+1n)/2n]]){
      const actual=copy.regs.match(new RegExp('x'+reg+'\\s+([0-9a-f]+)'));
      assert.ok(actual,copy.regs);
      assert.equal(BigInt('0x'+actual[1]),expected);
    }
    console.log(name,'EL1 copy loop passed. Median time per 2,000,000 instructions',copy.elapsed.toFixed(2),
      'ms. Slow loads/stores',copy.loads,copy.stores);
    await page.close();
  }
}finally{await browser.close();}
