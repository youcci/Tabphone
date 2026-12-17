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
    // A branch skips the only block using X2..X25 on 255 out of
    // 256 trips. An indirect backedge reenters the compiled region.
    const sparse=await page.evaluate(async()=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40080000n;
      const words=[0xd2800000,0xd2800001];
      for(let r=2;r<=25;r++)words.push(0xd2800000|(r<<5)|r); // mov xr,#r
      words.push(0x1000003c); // adr x28,loop
      const start=words.length;
      words.push(0x91000400,0xf2401c1f,0x54000321); // add x0,x0,#1 / tst x0,#255 / b.ne +100
      for(let r=2;r<=25;r++)words.push(0x91000000|(r<<10)|(r<<5)|r); // add xr,xr,#r
      words.push(0x91000421,0xd61f0380); // add x1,x1,#1 / br x28
      if(!m.loadRaw(address,new Uint8Array(new Uint32Array(words).buffer),address))throw Error('loadRaw');
      m.setJit(8,1);
      const count=262144,times=[];
      for(let i=0;i<9;i++){
        const begin=performance.now();
        const stop=m.run(5*count+24*(count/256)+(i?0:start));
        if(stop!=='Budget')throw Error(stop);
        if(i)times.push(performance.now()-begin);
      }
      times.sort((a,b)=>a-b);
      return {text:m.registersText(),iterations:9*count,ms:times[4],jitSteps:m.jitStats().jitSteps};
    });
    assert.ok(sparse.jitSteps>sparse.iterations*4);
    for(let r=0;r<=25;r++){
      const word=sparse.text.match(new RegExp('x'+r+'\\s+([0-9a-f]+)'));
      assert.ok(word,sparse.text);
      assert.equal(parseInt(word[1],16),r<2?sparse.iterations:r*(1+sparse.iterations/256),'sparse x'+r);
    }
    console.log(name,'sparse register median 262,144 iterations',sparse.ms.toFixed(2),'ms');
    await page.close();
  }
}finally{await browser.close();}
