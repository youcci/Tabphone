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
    // Four trips through a vector fill. The halves differ so we can
    // catch a duplicated lane as well as a bad final partial iteration.
    for(const mode of ['aligned','edge','unaligned','short']){
      const fill=await page.evaluate(async mode=>{
        const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
        const {exports}=await Emulator.instantiate(wasm);
        const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
        const address=0x40080000n;
        const dst=0x40100000+(mode==='edge'?0xfa0:mode==='unaligned'?17:32);
        const size=mode==='short'?256:mode==='edge'?2049:4096;
        const trips=Math.ceil(size/64);
        const image=new Uint8Array(0xa0000);
        const mov=(reg,n)=>[0xd2800000|((n&65535)<<5)|reg,0xf2a00000|((n>>>16)<<5)|reg];
        const prefix=[0xd2a00600,0xd5181040,0xd5033fdf, // enable FP and SIMD
          ...mov(0,0x40090000),0x3dc00007,...mov(1,dst),0xd2800007];
        new Uint32Array(image.buffer).set([...prefix,
          0xaa0103e3,0xd2800002|(size<<5), // x3=x1, x2=size
          0xad001c67,0xad011c67, // stp q7,q7 twice
          0x91010063,0xf1010042,0x54ffff88, // add / subs / b.hi
          0x9a1f00e7,0x17fffff8]); // adc x7,x7,xzr / b row
        for(let i=0;i<16;i++)image[65536+i]=i*13+1;
        if(!m.loadRaw(address,image,address))throw Error('loadRaw');
        m.setJit(8,1);
        const run=n=>{if(m.run(n)!=='Budget')throw Error('vector fill stop');};
        run(prefix.length);
        const reg=name=>parseInt(m.registersText().match(new RegExp(name+'\\s+([0-9a-f]+)'))[1],16);
        // With translation disabled an unaligned pair must take the
        // exception without modifying the destination.
        if(mode==='unaligned'){
          run(3);
          if(reg('pc')!==0x200||m.readPhys(BigInt(dst),64).some(x=>x))throw Error('unaligned fill');
          return {fault:true};
        }
        const samples=[],row=trips*5+4,count=mode==='aligned'?16384:32;
        for(let i=0;i<10;i++){
          const start=performance.now();
          run(row*count);
          if(i>=3)samples.push(performance.now()-start);
        }
        if(reg('x7')!==(size%64?0:10*count))throw Error(mode+' fill carry '+m.registersText());
        if(trips>4)for(let cut=18;cut<=25;cut++){
          run(2+cut);
          const pc=Number(address)+(prefix.length+2+cut%5)*4;
          if(reg('pc')!==pc||reg('x2')!==size-64*Math.floor((cut+1)/5)||
             reg('x3')!==dst+64*Math.floor((cut+2)/5))throw Error(mode+' '+cut+' '+m.registersText());
          run(row-2-cut);
        }
        const bytes=m.readPhys(BigInt(dst-1),trips*64+2);
        for(let i=0;i<bytes.length;i++){
          const want=i===0||i===bytes.length-1?0:((i-1)%16)*13+1;
          if(bytes[i]!==want)throw Error(mode+' fill byte '+i);
        }
        return {ms:samples.sort((a,b)=>a-b)[3],jit:m.jitStats().jitSteps,steps:row*count*10};
      },mode);
      if(mode==='unaligned'){assert.equal(fill.fault,true);continue;}
      assert.ok(fill.jit>.94*fill.steps);
      if(mode==='aligned')console.log(name,'vector fill median 64 MiB',fill.ms.toFixed(2),'ms');
    }
    await page.close();
  }
}finally{await browser.close();}
