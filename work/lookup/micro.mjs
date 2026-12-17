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
    // Follow two linked nodes with either distinct or competing page
    // translations. Each load produces the address of the next node.
    // Read back every write, including the high lane of Q stores.
    for(const mode of ['scalar','pair','vector']){
      for(const conflict of [false,true]){
        const visited=await page.evaluate(async({mode,conflict})=>{
          const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
          const {exports}=await Emulator.instantiate(wasm);
          const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
          const address=0x40080000n;
          const words=[
            0xd2a00600,0xd5181040,0xd5033fdf, // enable SIMD
            0xd2a80209,conflict?0xd2a80a0a:0xd2a80a2a, // x9=A, x10=B
            0xd28000a1,0xd2800122, // payloads 5 and 9
            0xa900052a,0xa9000949, // A=(B,5), B=(A,9)
            0xaa0903e3,0xd2800005 // x3=A, x5=0
          ];
          const start=words.length;
          for(let j=0;j<4;j++){
            if(mode==='scalar'){
              words.push(0xf9400063,0xf9400464, // ldr x3,[x3] / ldr x4,[x3,8]
                0xf9000864,0xf9400866,0x8b0600a5); // spill, reload and accumulate
            }else{
              if(mode==='pair')words.push(0xa9401063,0xa9011063); // ldp, stp
              else words.push(0x3dc00060,0x9e660003,0x4e183c04,0x3d800460); // ldr q, extract both, str q
              words.push(0xa9412067,0x8b0800a5); // ldp x7,x8,[x3,16] / add x5,x5,x8
            }
          }
          words.push(0x14000000|((start-words.length)&0x3ffffff));
          if(!m.loadRaw(address,new Uint8Array(new Uint32Array(words).buffer),address))throw Error('loadRaw');
          m.setJit(8,1);
          const times=[],count=65536;
          for(let i=0;i<10;i++){
            const then=performance.now();
            const stop=m.run(count*(words.length-start)+(i?0:start));
            if(stop!=='Budget')throw Error(stop);
            if(i>=3)times.push(performance.now()-then);
          }
          times.sort((a,b)=>a-b);
          return {text:m.registersText(),iterations:count*10,ms:times[3],jit:m.jitStats().jitSteps};
        },{mode,conflict});
        const expected=[[3,0x40100000],[5,28*visited.iterations]];
        if(mode==='scalar')expected.push([4,5],[6,5]);
        else expected.push([4,9],[7,0x40100000],[8,9]);
        assert.ok(visited.jit>15*visited.iterations);
        for(const [r,want] of expected){
          const word=visited.text.match(new RegExp('x'+r+'\\s+([0-9a-f]+)'));
          assert.ok(word,visited.text);
          assert.equal(parseInt(word[1],16),want,mode+' linked nodes x'+r);
        }
        console.log(name,conflict?'conflicting':'direct',mode,'median 262,144 visits',visited.ms.toFixed(2),'ms');
      }
    }
    await page.close();
  }
}finally{await browser.close()}
