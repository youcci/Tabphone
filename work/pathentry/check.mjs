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
    // Four consecutive byte indices into a table of 256 halfwords.
    // The accumulator wraps at 32 bits during the shifted adds.
    for(const mode of ['mapped','table edge','input edge','odd table','changed base']){
      const lookup=await page.evaluate(async mode=>{
        const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
        const {exports}=await Emulator.instantiate(wasm);
        const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
        const address=0x40080000n;
        const src=0x40090000+(mode==='input edge'?4093:0);
        const table=0x400a0000+(mode==='table edge'?3840:mode==='odd table'?1:0);
        const image=new Uint8Array(0x24000);
        const mov=(reg,n)=>[0xd2800000|((n&65535)<<5)|reg,0xf2a00000|((n>>>16)<<5)|reg];
        const prefix=[...mov(1,src),...mov(2,table),...mov(3,src+256),...mov(4,src),0xd2800009,0xd280000a];
        const body=[
          0x39400026,0x78667846,0x0b0620c6, // read table[src[0]], multiply by 257
          0x39400427,0x78677847,0x0b0700c6,0x0b0620c6,
          0x39400827,0x78677847,0x0b0700c6,0x0b0620c6,
          0x39400c27,0x78677847,
          0x8b060129,0xcb070129, // x9 += x6 - x7
          0x91001021,0xeb03003f,0x54fffde3, // advance, cmp, b.lo
          0x9a1f014a,0xaa0403e1,0x17ffffec]; // adc, reset pointer, repeat
        // Change the table register in an intervening operation. The
        // following pairs must read from the new table at x2+2.
        if(mode==='changed base'){
          prefix.push(...mov(5,2));
          body[2]=0x8b050042; // add x2,x2,x5
          body[13]=0xcb050042; // sub x2,x2,x5
        }
        new Uint32Array(image.buffer).set([...prefix,...body]);
        const data=image.subarray(src-Number(address),src-Number(address)+256);
        const weights=new DataView(image.buffer,table-Number(address));
        for(let i=0;i<256;i++)data[i]=(237*i+129)&255;
        for(let i=0;i<=256;i++)weights.setUint16(2*i,(61233*i+65535)&65535,true);
        const value=(i,offset=0)=>weights.getUint16(2*(data[i]+offset),true);
        const changed=Number(mode==='changed base');
        let total=0n;
        const pair=i=>{
          const a=value(i)*(changed?1:257);
          return [(((a+value(i+1,changed))*257+value(i+2,changed))*257)>>>0,value(i+3,changed)];
        };
        for(let i=0;i<256;i+=4){
          const [a,b]=pair(i);
          total+=BigInt((changed?0:a)-b);
        }
        if(!m.loadRaw(address,image,address))throw Error('loadRaw');
        m.setJit(8,1);
        const run=n=>{if(m.run(n)!=='Budget')throw Error('table lookup stop');};
        run(prefix.length);
        const reg=name=>BigInt('0x'+m.registersText().match(new RegExp(name+'\\s+([0-9a-f]+)'))[1]);
        if(mode==='odd table'){
          run(2);
          if(reg('pc')!==0x200n||reg('x6')!==BigInt(data[0]))throw Error('unaligned table');
          return {fault:true};
        }
        const samples=[],row=64*18+3,count=mode==='mapped'?4096:32;
        for(let i=0;i<10;i++){
          const start=performance.now();
          run(row*count);
          if(i>=3)samples.push(performance.now()-start);
        }
        const [a,b]=pair(252);
        if(reg('x9')!==BigInt.asUintN(64,total*BigInt(count*10))||reg('x10')!==BigInt(count*10)||
           reg('x6')!==BigInt(a)||reg('x7')!==BigInt(b)||reg('x2')!==BigInt(table))
          throw Error(mode+' table registers '+m.registersText());
        for(let cut=1;cut<=13;cut++){
          run(cut);
          if(reg('pc')!==address+BigInt(4*(prefix.length+cut)))throw Error('lookup cut '+cut);
          run(row-cut);
        }
        return {ms:samples.sort((a,b)=>a-b)[3],jit:m.jitStats().jitSteps,steps:row*count*10};
      },mode);
      if(mode==='odd table'){assert.equal(lookup.fault,true);continue;}
      assert.ok(lookup.jit>.94*lookup.steps);
      if(mode==='mapped')console.log(name,'table lookup median 1,048,576 indices',lookup.ms.toFixed(2),'ms');
    }
    await page.close();
  }
}finally{await browser.close();}
