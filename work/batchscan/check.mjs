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
    // Sample a fixed-point 32-bit row. Check every output, including
    // overlapping rows where each store feeds the very next read.
    for(const mode of ['linear','overlap','page edge','fractional','signed wrap']){
      const scan=await page.evaluate(async mode=>{
        const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
        const {exports}=await Emulator.instantiate(wasm);
        const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
        const address=0x40080000n;
        const src=mode==='page edge'?0x40100fd4:0x40100000;
        const dst=mode==='overlap'?src+4:mode==='page edge'?0x40200ff0:0x40200000;
        const first=mode==='signed wrap'?0x7ffc0000:0;
        const step=mode==='fractional'?0x8000:0x10000;
        const image=new Uint32Array(0x190000/4);
        const index=a=>(a-Number(address))/4;
        const mov=(reg,n)=>[0xd2800000|((n&65535)<<5)|reg,0xf2a00000|((n>>>16)<<5)|reg];
        const prefix=[...mov(0,src),...mov(1,dst),...mov(3,step)];
        const body=[...mov(2,first),0xd2802004,0xaa0103e6, // x4=256 / mov x6,x1
          0x934e7c45,0x927ef4a5,0xb8656805, // sbfx / and / ldr w5,[x0,x5]
          0x0b030042,0xb80044c5, // add w2,w2,w3 / str w5,[x6],#4
          0x71000484,0x54ffff41,0x17fffff5]; // subs / b.ne inner / b row
        image.set([...prefix,...body]);
        const source=i=>index(src)+((first+i*step)>>16);
        for(let i=0;i<256;i++)image[source(i)]=Math.imul(i+1,0x9e3779b9);
        if(!m.loadRaw(address,new Uint8Array(image.buffer),address))throw Error('loadRaw');
        for(let i=0;i<256;i++)image[index(dst)+i]=image[source(i)];
        m.setJit(8,1);
        const run=n=>{if(m.run(n)!=='Budget')throw Error('row stop');};
        run(prefix.length);
        const samples=[],row=256*7+5,count=mode==='linear'?4096:16;
        for(let i=0;i<10;i++){
          const start=performance.now();
          run(row*count);
          if(i>=3)samples.push(performance.now()-start);
        }
        // Straddle the eighth trip and stop within the ninth.
        for(let cut=55;cut<=63;cut++){
          run(4+cut);
          const reg=name=>parseInt(m.registersText().match(new RegExp(name+'\\s+([0-9a-f]+)'))[1],16);
          const pc=Number(address)+(prefix.length+4+cut%7)*4;
          if(reg('pc')!==pc||reg('x4')!==256-Math.floor((cut+1)/7)||
             reg('x6')!==dst+4*Math.floor((cut+2)/7)||
             reg('x2')!==((first+step*Math.floor((cut+3)/7))>>>0))throw Error(mode+' '+cut+' '+m.registersText());
          run(row-4-cut);
        }
        const bytes=m.readPhys(BigInt(dst),1024);
        const got=new DataView(bytes.buffer,bytes.byteOffset);
        for(let i=0;i<256;i++)if(got.getUint32(i*4,true)!==image[index(dst)+i])throw Error(mode+' pixel '+i);
        return {ms:samples.sort((a,b)=>a-b)[3],jit:m.jitStats().jitSteps,steps:row*count*10};
      },mode);
      assert.ok(scan.jit>.94*scan.steps);
      if(mode==='linear')console.log(name,'fixed-point sampling median 1,048,576 pixels',scan.ms.toFixed(2),'ms');
    }
    await page.close();
  }
}finally{await browser.close();}
