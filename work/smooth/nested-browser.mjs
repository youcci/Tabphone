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
    // Nested counted loops with a self-edge inside a multi-entry region.
    // Stop at every instruction around the last inner iteration.
    const loops=await page.evaluate(async()=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40080000n;
      const words=new Uint32Array([
        0xd2800000, // mov x0,#0
        0xd2800001, // mov x1,#0
        0xd2802002, // outer: mov x2,#256
        0x91000400, // inner: add x0,x0,#1
        0xf1000442, // subs x2,x2,#1
        0x54ffffc1, // b.ne inner
        0x91000421, // add x1,x1,#1
        0x17fffffb, // b outer
      ]);
      if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
      m.setJit(8,1);
      const lap=3*256+3,laps=8192,start=m.steps;
      const run=n=>{const stop=m.run(n);if(stop!=='Budget')throw Error(stop);};
      const reg=name=>parseInt(m.registersText().match(new RegExp(name+'\\s+([0-9a-f]+)'))[1],16);
      run(2);
      const samples=[];
      for(let i=0;i<10;i++){
        const t=performance.now();
        run(lap*laps);
        const ms=performance.now()-t;
        if(i>=3)samples.push(ms);
        if(reg('x0')!==(i+1)*laps*256||reg('x1')!==(i+1)*laps||
           reg('x2')!==0||reg('pc')!==Number(address)+8)throw Error(m.registersText());
      }
      run(lap-5);
      const edges=[];
      for(let step=0;step<7;step++){
        edges.push([reg('pc')-Number(address),reg('x0')-laps*2560,reg('x1')-laps*10,reg('x2')]);
        run(1);
      }
      return {edges,steps:Number(m.steps-start),jit:m.jitStats().jitSteps,ms:samples.sort((a,b)=>a-b)[3]};
    });
    assert.deepEqual(loops.edges,[[12,255,0,1],[16,256,0,1],[20,256,0,0],[24,256,0,0],
      [28,256,1,0],[8,256,1,0],[12,256,1,256]]);
    assert.equal(loops.steps,771*(81920+1)+4);
    assert.ok(loops.jit>60_000_000);
    console.log(name,'nested loops median 2,097,152 inner iterations',loops.ms.toFixed(2),'ms');
    await page.close();
  }
}finally{await browser.close()}
