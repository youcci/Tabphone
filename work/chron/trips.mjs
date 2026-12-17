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
    // The common path skips two blocks. Only one writes X2..X17 and
    // the other consumes them. Enter the reader on alternate rare trips.
    // The other two cases link functions across pages with a deferred
    // zero test, with and without live SIMD registers.
    for(const mode of ['two blocks','zero test','vector link']){
      const data=await page.evaluate(async mode=>{
        const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
        const {exports}=await Emulator.instantiate(wasm);
        const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
        const address=0x40080000n;
        const words=new Uint32Array(2048),count=1<<18;
        const run=steps=>{if(m.run(steps)!=='Budget')throw Error('link budget');};
        let setup,steps;
        if(mode==='two blocks'){
          const code=[0xd2800000,0xd2800001,0x1000003c]; // clear x0,x1 / adr x28,loop
          setup=code.length;
          code.push(0x91000400,0xf2401c1f,0x54000441); // add / tst #255 / b.ne end
          for(let r=2;r<=17;r++)code.push(0x91000000|(r<<10)|r); // add xr,x0,#r
          code.push(0x36400220); // tbz w0,#8,end
          for(let r=2;r<=17;r++)code.push(0x8b000021|(r<<16)); // add x1,x1,xr
          code.push(0xd61f0380); // end: br x28
          words.set(code);
          steps=4*count+17*(count/256)+16*(count/512);
        }else{
          const simd=mode==='vector link';
          words.set([0xd2a00600,0xd5181040,0xd5033fdf, // enable SIMD
            0xd2800000,0xd2800003]); // clear x0,x3
          setup=5;
          const from=[0x91000400,...(simd?[0x9e670000]:[]),0x7200001f]; // add / fmov d0,x0 / tst w0,#1
          const to=[...(simd?[0x9e660002]:[]),0x9a831463]; // fmov x2,d0 / cinc x3,x3,eq
          const branch=(start,end)=>0x14000000|((end-start)&0x03ffffff);
          words.set([...from,branch(setup+from.length,1024)],setup);
          words.set([...to,branch(1024+to.length,setup)],1024);
          steps=(from.length+to.length+2)*count;
        }
        if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
        m.setJit(8,1);
        run(setup);
        const times=[];
        for(let i=0;i<10;i++){
          const begin=performance.now();
          run(steps);
          if(i>=3)times.push(performance.now()-begin);
        }
        return {text:m.registersText(),iterations:10*count,steps:10*steps,
          jit:m.jitStats().jitSteps,ms:times.sort((a,b)=>a-b)[3]};
      },mode);
      const n=data.iterations;
      assert.ok(data.jit>data.steps*.99);
      const expected=[[0,n]];
      if(mode==='two blocks'){
        const reads=n/512;
        expected.push([1,16*256*reads*reads+152*reads]);
        for(let r=2;r<=17;r++)expected.push([r,n+r]);
      }else{
        expected.push([3,n/2]);
        if(mode==='vector link')expected.push([2,n]);
      }
      for(const [r,value] of expected){
        const word=data.text.match(new RegExp('x'+r+'\\s+([0-9a-f]+)'));
        assert.ok(word,data.text);
        assert.equal(parseInt(word[1],16),value,mode+' x'+r);
      }
      console.log(name,mode,'median 262,144 iterations',data.ms.toFixed(2),'ms');
    }
    await page.close();
  }
}finally{await browser.close();}
