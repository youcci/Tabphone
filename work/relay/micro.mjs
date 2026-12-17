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
    // Nested calls on three executable pages, once with a link saved
    // in a register and once with a stack frame. The innermost callee
    // observes the caller's live SP and the outer loop uses the return
    // values. Cut a call short at each instruction in turn.
    for(const frame of [false,true]){
      const calls=await page.evaluate(async frame=>{
        const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
        const {exports}=await Emulator.instantiate(wasm);
        const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
        const address=0x40080000n;
        const words=new Uint32Array(3072);
        const branch=(to,from,link)=>(link?0x94000000:0x14000000)|((to-from)&0x03ffffff);
        words.set([
          0xd2800000,0xd2800001,0xd2800002,0xd2800008, // clear x0, x1, x2 and x8
          0xd2a8014c,0x9100019f, // mov x12,#0x400a0000 / mov sp,x12
          branch(1024,6,true),0x8b080042,branch(6,8,false) // bl / add x2,x2,x8 / b loop
        ]);
        words.set([
          frame?0xa9bf7bfd:0xaa1e03e9, // stp x29,x30,[sp,#-16]! / mov x9,x30
          0xd10083ff,0x91000508, // sub sp,sp,#32 / add x8,x8,#1
          branch(2048,1027,true),
          0x910083ff, // add sp,sp,#32
          frame?0xa8c17bfd:0xaa0903fe, // ldp x29,x30,[sp],#16 / mov x30,x9
          0xd65f03c0
        ],1024);
        words.set([
          0x91000400,0x8b000021,0x910003ed,0xd65f03c0 // add x0,x0,#1 / add x1,x1,x0 / mov x13,sp / ret
        ],2048);
        if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
        m.setJit(8,1);
        const run=n=>{if(m.run(n)!=='Budget')throw Error('nested calls stopped');};
        run(6);
        const times=[], count=1<<18;
        for(let i=0;i<10;i++){
          const begin=performance.now();
          run(14*count);
          if(i>=3)times.push(performance.now()-begin);
        }
        for(let i=1;i<=14;i++){run(i);run(28-i);}
        times.sort((a,b)=>a-b);
        return {text:m.registersText(),iterations:10*count+28,ms:times[3],jitSteps:m.jitStats().jitSteps};
      },frame);
      const n=calls.iterations,sum=n*(n+1)/2;
      assert.ok(calls.jitSteps>13*n);
      for(const [r,want] of [[0,n],[1,sum],[2,sum],[8,n],[13,0x400a0000-(frame?48:32)],[30,0x4008001c]]){
        const word=calls.text.match(new RegExp('x'+r+'\\s+([0-9a-f]+)'));
        assert.ok(word,calls.text);
        assert.equal(parseInt(word[1],16),want,'nested calls x'+r);
      }
      console.log(name,frame?'stack':'register','link median 262,144 nested calls',calls.ms.toFixed(2),'ms');
    }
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
}finally{await browser.close()}
