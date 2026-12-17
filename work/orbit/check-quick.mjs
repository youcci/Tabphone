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
    // Integer, scalar FP and Q transfers with a changing base. Initialize
    // the upper lanes before each scalar load so missing zeroing is visible.
    for(const offset of [0,-1,0xfe0,0xfc0]){
      const mixed=await page.evaluate(async offset=>{
        const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
        const {exports}=await Emulator.instantiate(wasm);
        const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
        const address=0x40080000n;
        const words=[
          0xd2a00600, // mov x0,#(3<<20)
          0xd5181040, // msr cpacr_el1,x0
          0xd5033fdf, // isb
          0xd2a80201, // mov x1,#0x40100000
          0xf2800a01, // movk x1,#80
          0xd2800023, // mov x3,#1
          0x92800fe4, // mov x4,#-128
          0xd2801fe5, // mov x5,#255
          0xd2802046, // mov x6,#258
          0x4f02e480, // movi v0.16b,#0x44
          0x4f05e4a1, // movi v1.16b,#0xa5
          0x4f01e662, // movi v2.16b,#0x33
          0xaa0103e9, // mov x9,x1
          0xa9bb1123, // stp x3,x4,[x9,#-80]!
          0x39004525, // strb w5,[x9,#17]
          0xb9001526, // str w6,[x9,#20]
          0xfd000d20, // str d0,[x9,#24]
          0xad010921, // stp q1,q2,[x9,#32]
          0x29081123, // stp w3,w4,[x9,#64]
          0x79009126, // strh w6,[x9,#72]
          0x39804527, // ldrsb x7,[x9,#17]
          0xbd401521, // ldr s1,[x9,#20]
          0x6d418d22, // ldp d2,d3,[x9,#24]
          0x3dc00d24, // ldr q4,[x9,#48]
          0x6948312b, // ldpsw x11,x12,[x9,#64]
          0x7940912d, // ldrh w13,[x9,#72]
          0xa8c53d2e, // ldp x14,x15,[x9],#80
          0xadbd8921, // stp q1,q2,[x9,#-80]!
          0x3d800923, // str q3,[x9,#32]
          0x3d800d24, // str q4,[x9,#48]
          0xf9002129, // str x9,[x9,#64]
          0xa8c14530, // ldp x16,x17,[x9],#16
          0xf8408532, // ldr x18,[x9],#8
          0xb9400934, // ldr w20,[x9,#8]
          0xa9415935, // ldp x21,x22,[x9,#16]
          0xa941e137, // ldp x23,x24,[x9,#24]
          0xf9401539, // ldr x25,[x9,#40]
          0x91000c63, // add x3,x3,#3
          0x17ffffe3, // b loop
        ];
        if(offset===-1){
          // Alternate two guest pages 4 MiB apart, sharing a TLB slot.
          words.splice(9,0,0xd26a0021); // eor x1,x1,#0x400000
          words[words.length-1]--;
          offset=0;
        }
        words[4]=0xf2800001|((offset+80)<<5);
        const start=9;
        if(!m.loadRaw(address,new Uint8Array(new Uint32Array(words).buffer),address))throw Error('loadRaw');
        m.setJit(8,1);
        const times=[],loops=offset?4096:65536;
        for(let i=0;i<9;i++){
          const t=performance.now();
          const stop=m.run(loops*(words.length-start)+(i?0:start));
          if(stop!=='Budget')throw Error(stop);
          if(i)times.push(performance.now()-t);
        }
        times.sort((a,b)=>a-b);
        return {regs:m.registersText(),iterations:9*loops,ms:times[4],jitSteps:m.jitStats().jitSteps};
      },offset);
      const origin=0x40100000+Math.max(0,offset);
      assert.ok(mixed.jitSteps>mixed.iterations*27);
      const last=1+3*(mixed.iterations-1);
      const d0=0x4444444444444444n,d1=0xa5a5a5a5a5a5a5a5n,d2=0x3333333333333333n;
      for(const [reg,expected] of [[3,last+3],[7,0xffffffffffffffffn],[9,origin+24],
          [11,last],[12,0xffffffffffffff80n],[13,258],[14,last],[15,0xffffffffffffff80n],
          [16,258],[17,0],[18,d0],[20,0xa5a5a5a5],[21,0],[22,d2],[23,d2],[24,d2],[25,origin]]){
        const word=mixed.regs.match(new RegExp('x'+reg+'\\s+([0-9a-f]+)'));
        assert.ok(word,mixed.regs);
        assert.equal(BigInt('0x'+word[1]),BigInt(expected),'offset '+offset+' x'+reg);
      }
      if(offset<=0)console.log(name,offset?'conflicting':'direct','mixed transfer median 65,536 iterations',mixed.ms.toFixed(2),'ms');
    }
    await page.close();
  }
}finally{await browser.close();}
