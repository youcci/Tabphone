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
    // One slow access of each type per root. All 160,000 groups alternate between these two roots.
    // In a multi-build comparison only require this of the last build.
    if(!args.length || name===args.at(-1)){
      assert.equal(copy.loads,2);
      assert.equal(copy.stores,2);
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
    // Eight hot blocks at addresses that collided under the old XOR
    // index. Count the loop, actual compiled steps and target evictions.
    const branches=await page.evaluate(async()=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40800000n;
      const stride=0x80020/4;
      const words=new Uint32Array(7*stride+2);
      for(let i=0;i<8;i++){
        words[i*stride]=0x91000400; // add x0,x0,#1
        const distance=(i===7?-7:1)*stride-1;
        words[i*stride+1]=0x14000000|(distance&0x3ffffff);
      }
      if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
      m.setJit(8,1);
      const times=[],count=65536;
      for(let i=0;i<9;i++){
        const start=performance.now();
        const stop=m.run(2*count);
        if(stop!=='Budget')throw Error(stop);
        if(i)times.push(performance.now()-start);
      }
      times.sort((a,b)=>a-b);
      const {jcEvicts,jitSteps}=m.jitStats();
      return {text:m.registersText(),jcEvicts,jitSteps,count:9*count,ms:times[4]};
    });
    assert.equal(parseInt(branches.text.match(/x0\s+([0-9a-f]+)/)[1],16),branches.count);
    assert.ok(branches.jitSteps>branches.count*1.9);
    assert.equal(branches.jcEvicts,0);
    console.log(name,'spaced branches',branches.jcEvicts,'evictions, median 65,536 branches',branches.ms.toFixed(2),'ms');
    // Cycle through 32 instruction pages and invalidate either this
    // ASID, another ASID, one code page or a nearby data page.
    // Identity mapping makes the
    // expected X0 independent of translation. Count resolved branches
    // separately so a noisy performance clock cannot decide correctness.
    for(const target of [0,1,"code","adjacent"]){
      const cache=await page.evaluate(async target=>{
        const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
        const {exports}=await Emulator.instantiate(wasm);
        const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
        const address=0x40800000n;
        const stride=1024,blocks=32,count=2048;
        const words=new Uint32Array((blocks-1)*stride+2);
        const byPage=typeof target==='string';
        const page=Number(address>>12n)+(target==='code'?7:blocks);
        const invalidation=byPage?
          [0xd2a00009|((page>>>16)<<5), // movz x9,#upper,lsl #16
           0x91000129|((page&0xffff)<<10), // add x9,x9,#lower
           0xd5088729]: // tlbi vae1,x9
          [0xd2e00009|(target<<5), // movz x9,#asid,lsl #48
           0xd5088749]; // tlbi aside1,x9
        const first=2+invalidation.length;
        words.set([0xd2b0000a, // movz x10,#0x8000,lsl #16 (two 4 KiB granules)
                   0xd518204a, // msr tcr_el1,x10
                   ...invalidation]);
        for(let i=0;i<blocks;i++){
          const at=i?i*stride:first;
          const destination=i===blocks-1?first-1:(i+1)*stride;
          words[at]=0x91000400; // add x0,x0,#1
          words[at+1]=0x14000000|((destination-at-1)&0x3ffffff);
        }
        if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
        m.setJit(8,1);
        const times=[];
        for(let i=0;i<8;i++){
          const start=performance.now();
          const stop=m.run(count*(2*blocks+1)+(i?0:first-1));
          if(stop!=='Budget')throw Error(stop);
          if(i)times.push(performance.now()-start);
        }
        times.sort((a,b)=>a-b);
        const {jitSteps,resolveHits,tlbiPartial,epochsTlbi}=m.jitStats();
        return {text:m.registersText(),expected:count*blocks*8,jitSteps,resolveHits,tlbiPartial,epochsTlbi,ms:times[3]};
      },target);
      assert.equal(parseInt(cache.text.match(/x0\s+([0-9a-f]+)/)[1],16),cache.expected);
      assert.ok(cache.jitSteps>cache.expected*1.9);
      console.log(name,typeof target==='string'?'VAE1':'ASIDE1',target,'median time per 65,536 branches',cache.ms.toFixed(2),
        'ms, resolutions',cache.resolveHits,'partial',cache.tlbiPartial,'full',cache.epochsTlbi);
      if(name===args.at(-1)||!args.length){
        assert.ok(cache.tlbiPartial>16000);
        assert.equal(cache.epochsTlbi,0);
        if(target===0)assert.ok(cache.resolveHits>450000);
        else if(target==='code')assert.ok(cache.resolveHits>15000&&cache.resolveHits<18000,cache.resolveHits);
        else assert.ok(cache.resolveHits<500);
      }
    }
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
    // Four independently translated regions consume one another's
    // arithmetic, logical and directly written condition codes. The last
    // region also reads carry from a subtraction in the same block.
    const flags=await page.evaluate(async()=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40080000n;
      const words=new Uint32Array([
        0xd2800000,0xd2800002,0xd2800003,0xd2800004,0xd2800006, // clear counters
        0xd2a40017, // mov x23,#0x20000000
        0x100000f4,0x10000135,0x10000176,0x10000038, // adr x20..22,x24
        0x91000400,0xf110001f,0xd61f0280, // add x0,x0,#1 / cmp x0,#1024 / br x20
        0x9a1f0042,0xf240001f,0xd61f02a0, // adc x2,x2,xzr / tst x0,#1 / br x21
        0x9a831463,0xd51b4217,0xd61f02c0, // cinc x3,x3,eq / msr nzcv,x23 / br x22
        0xba1f0084,0xf1000405,0x9a1f00c6,0xd61f0300 // adcs x4,x4,xzr / subs x5,x0,#1 / adc x6,x6,xzr / br x24
      ]);
      if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
      m.setJit(8,1);
      const iterations=1<<18;
      // End calls at different instructions, forcing flags back to the CPU.
      let left=iterations*13+10;
      while(left>0){
        const n=Math.min(left,8191);
        if(m.run(n)!=='Budget')throw Error('flags stop');
        left-=n;
      }
      return {text:m.registersText(),iterations,jitSteps:m.jitStats().jitSteps};
    });
    const trips=flags.iterations;
    assert.ok(flags.jitSteps>trips*12);
    for(const [r,n] of [[0,trips],[2,trips-1023],[3,trips/2],[4,trips],[5,trips-1],[6,trips]]){
      const word=flags.text.match(new RegExp('x'+r+'\\s+([0-9a-f]+)'));
      assert.ok(word,flags.text);
      assert.equal(parseInt(word[1],16),n,'flags x'+r);
    }
    console.log(name,'cross-region flags passed',flags.jitSteps,'JIT steps');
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
    // Sparse and descending accesses, mixed single and paired transfers,
    // a signed byte extended to W or X, and a final load changing its
    // base. In the last case misalign the base once the loop is hot.
    // MMU-off Device accesses must take the alignment exception.
    for(const offset of [0,0xff0,0xff8]){
      const group=await page.evaluate(async offset=>{
        const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
        const {exports}=await Emulator.instantiate(wasm);
        const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
        const address=0x40080000n;
        const words=[0xd2a80209,0xf2800009|(offset<<5), // x9 = 0x40100000 + offset
                     0xd2800001,0xd2800fe2,0xd2801023]; // x1=0, x2=127, x3=129
        const start=words.length;
        words.push(0x91000421); // add x1,x1,1
        if(offset===0xff8)words.push(0x8b412929); // add x9,x9,x1,lsr #10
        words.push(0xaa0903ea, // mov x10,x9
          0xf9001121,0xa9000d22,0xf9000921, // str x1 +32; stp x2,x3; str x1 +16
          0xf9401124,0xa9401925,0xf9400927, // ldr x4 +32; ldp x5,x6; ldr x7 +16
          0x39c02128,0x3980212b,0x3940012c, // ldrsb w8 +8; ldrsb x11 +8; ldrb w12
          0xf940012d,0x9100212e,0xf9000d2e, // ldr x13; add x14,x9,8; str x14 +24
          0xf9400d4a,0xf940014f); // ldr x10,[x10,24]; ldr x15,[x10] via the new base
        words.push(0x14000000|((start-words.length)&0x3ffffff));
        if(!m.loadRaw(address,new Uint8Array(new Uint32Array(words).buffer),address))throw Error('loadRaw');
        m.setJit(8,1);
        const times=[],count=offset?4096:65536;
        for(let i=0;i<9;i++){
          const begin=performance.now();
          const stop=m.run(count*(words.length-start)+(i?0:start));
          if(stop!=='Budget')throw Error(stop);
          if(i)times.push(performance.now()-begin);
        }
        times.sort((a,b)=>a-b);
        return {text:m.registersText(),count:9*count,ms:times[4],jitSteps:m.jitStats().jitSteps};
      },offset);
      if(offset===0xff8){
        assert.ok(group.jitSteps>15000);
        assert.match(group.text,/pc\s+0*200\b/);
        assert.match(group.text,/x1\s+0*400\b/);
        assert.match(group.text,/x4\s+0*3ff\b/);
        continue;
      }
      assert.ok(group.jitSteps>group.count*15);
      for(const [reg,expected] of [[4,group.count],[5,127],[6,129],[7,group.count],[8,0xffffff81],
                                  [10,0x40100008+offset],[11,0xffffffffffffff81n],[12,127],[13,127],[15,129]]){
        const word=group.text.match(new RegExp('x'+reg+'\\s+([0-9a-f]+)'));
        assert.ok(word,group.text);
        assert.equal(BigInt('0x'+word[1]),BigInt(expected),'offset '+offset+' x'+reg);
      }
      if(!offset)console.log(name,'scalar and pair median 65,536 iterations',group.ms.toFixed(2),'ms');
    }
    // Integer, scalar FP and Q transfers with a changing base. Initialize
    // the upper lanes before each scalar load so missing zeroing is visible.
    for(const [offset,conflict] of [[0,false],[0,true],[0xfe0,false],[0xfc0,true]]){
      const mixed=await page.evaluate(async({offset,conflict})=>{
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
        if(conflict){
          // Alternate two guest pages 4 MiB apart, sharing a TLB slot.
          words.splice(9,0,0xd26a0021); // eor x1,x1,#0x400000
          words[words.length-1]--;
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
      },{offset,conflict});
      const origin=0x40100000+offset;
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
      if(!offset)console.log(name,conflict?'conflicting':'direct','mixed transfer median 65,536 iterations',mixed.ms.toFixed(2),'ms');
    }
    // Save 16 X registers as four pairs twice, reload eight Q registers,
    // copy them as Q pairs, then read the result into 16 different Xs.
    // The two unaligned page positions force slow loads and stores.
    for(const offset of [0,0xfa0,0xf60]){
      const pairs=await page.evaluate(async offset=>{
        const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
        const {exports}=await Emulator.instantiate(wasm);
        const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
        const address=0x40080000n;
        const words=[0xd2a00600,0xd5181040,0xd5033fdf, // enable FP and SIMD
                     0xd2a80209,0xf2800009|(offset<<5)]; // x9 = 0x40100000 + offset
        for(let i=1;i<=8;i++)words.push(0xd2800000|(i<<5)|i);
        const start=words.length;
        const pair=(op,first,index)=>op|(index<<15)|((first+1)<<10)|(9<<5)|first;
        for(let i=0;i<8;i++)words.push(pair(0xa9000000,1+2*(i%4),2*i));
        for(let i=0;i<4;i++)words.push(pair(0xad400000,2*i,2*i));
        for(let i=0;i<4;i++)words.push(pair(0xad000000,2*i,8+2*i));
        for(let i=0;i<8;i++)words.push(pair(0xa9400000,10+2*i,16+2*i));
        words.push(0x91000421);
        words.push(0x14000000|((start-words.length)&0x3ffffff));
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
      assert.ok(pairs.jitSteps>pairs.iterations*25);
      for(let i=10;i<26;i++){
        const match=pairs.regs.match(new RegExp('x'+i+'\\s+([0-9a-f]+)'));
        assert.ok(match,pairs.regs);
        assert.equal(parseInt(match[1],16),(i-10)%8?(i-10)%8+1:pairs.iterations,'pair x'+i);
      }
      if(!offset)console.log(name,'EL1 X/Q pair loop passed. Median for 65,536 iterations',pairs.ms.toFixed(2),'ms');
    }
    // Exercise the real system instruction and JIT invalidation log. With
    // identity translation there are no wide block entries to invalidate.
    const tlbi=await page.evaluate(async()=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40080000n;
      const words=new Uint32Array([
        0xd2b00005,0xd5182045,0xd5033fdf, // TCR_EL1, 4 KiB granules, then ISB
        0xd5088720,0x91000400,0x17fffffe  // tlbi vae1,x0 / add x0,x0,#1 / b .-8
      ]);
      if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
      m.setJit(8,1);
      const times=[];
      for(let i=0;i<8;i++){
        const t=performance.now();
        const stop=m.run(3*65536+(i?0:3));
        if(stop!=='Budget')throw Error(stop);
        if(i)times.push(performance.now()-t);
      }
      times.sort((a,b)=>a-b);
      return {ms:times[3],regs:m.registersText(),partial:m.jitStats().tlbiPartial};
    });
    assert.match(tlbi.regs,/x0\s+0000000000080000/);
    assert.ok(tlbi.partial>500_000,String(tlbi.partial));
    console.log(name,'EL1 page invalidation loop passed. Median for 65,536 iterations',tlbi.ms.toFixed(2),'ms');
    // One Newton step with 4 and its exact reciprocal square root. Check
    // both the correction factor and the in-place product in all four lanes.
    const fp16=await page.evaluate(async()=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40080000n;
      const words=new Uint32Array([
        0xd2a00600,0xd5181040,0xd5033fdf, // enable FP and SIMD
        0x52870000, // mov w0,#0x3800
        0x52888001, // mov w1,#0x4400
        0x0e020c05, // dup v5.4h,w0
        0x0e020c30, // dup v16.4h,w1
        0x2e451ca7, // fmul v7.4h,v5.4h,v5.4h
        0x0ec73e07, // frsqrts v7.4h,v16.4h,v7.4h
        0x2e451ce5, // fmul v5.4h,v7.4h,v5.4h
        0x4e083ca2, // umov x2,v5.d[0]
        0x4e083ce3, // umov x3,v7.d[0]
        0x17fffffb  // b .-20
      ]);
      if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
      m.setJit(8,1);
      const times=[];
      for(let i=0;i<8;i++){
        const t=performance.now();
        const stop=m.run(65536*6+(i?0:7));
        if(stop!=='Budget')throw Error(stop);
        if(i)times.push(performance.now()-t);
      }
      times.sort((a,b)=>a-b);
      return {ms:times[3],regs:m.registersText(),jitSteps:m.jitStats().jitSteps};
    });
    assert.ok(fp16.jitSteps>3_000_000);
    assert.match(fp16.regs,/x2\s+3800380038003800/);
    assert.match(fp16.regs,/x3\s+3c003c003c003c00/);
    console.log(name,'FP16 reciprocal square root loop passed. Median for 65,536 iterations',fp16.ms.toFixed(2),'ms');
    // Two refinements of the estimate must preserve the temporary,
    // the final vector and the instruction count through the JIT.
    const refined=await page.evaluate(async()=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40080000n;
      const words=new Uint32Array([
        0xd2a00600,0xd5181040,0xd5033fdf, // enable FP and SIMD
        0x52888001,0x0e020c30, // v16.4h = four 4s
        0x2ef9da05, // frsqrte v5.4h,v16.4h
        0x2e451ca7,0x0ec73e07,0x2e451ce5, // Newton refinement
        0x2e451ca7,0x0ec73e07,0x2e471ca5, // repeat with reversed final multiply
        0x4e083ca2,0x4e083ce3, // move both results to X registers
        0x17fffff7 // b .-36
      ]);
      if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
      m.setJit(8,1);
      const times=[];
      for(let i=0;i<8;i++){
        const t=performance.now();
        const stop=m.run(65536*10+(i?0:5));
        if(stop!=='Budget')throw Error(stop);
        if(i)times.push(performance.now()-t);
      }
      times.sort((a,b)=>a-b);
      return {ms:times[3],regs:m.registersText(),jitSteps:m.jitStats().jitSteps};
    });
    assert.ok(refined.jitSteps>5_000_000);
    assert.match(refined.regs,/x2\s+3800380038003800/);
    assert.match(refined.regs,/x3\s+3c003c003c003c00/);
    console.log(name,'FP16 estimate and two refinements passed. Median for 65,536 iterations',refined.ms.toFixed(2),'ms');
    // The three constants sit immediately after the branch. LDR S/D
    // must clear all unused bits of each destination vector.
    const literal=await page.evaluate(async()=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40080000n;
      const words=new Uint32Array([
        0xd2a00600,0xd5181040,0xd5033fdf,0xd503201f,
        0x1c000120,0x5c000121,0x9c000142, // ldr s0, d1, q2 from PC +36,+36,+40
        0x4e083c09,0x4e083c2a,0x4e083c4b,0x4e183c4c,0x4e183c2d,
        0x17fffff8,
        0x89abcdef,0xbaddecaf,0x76543210,
        0x11223344,0x55667788,0x99aabbcc,0xddeeff00
      ]);
      if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
      m.setJit(8,1);
      const stop=m.run(4+9*131072);
      if(stop!=='Budget')throw Error(stop);
      return {regs:m.registersText(),jitSteps:m.jitStats().jitSteps};
    });
    assert.match(literal.regs,/x9\s+0000000089abcdef/);
    assert.match(literal.regs,/x10\s+76543210baddecaf/);
    assert.match(literal.regs,/x11\s+5566778811223344/);
    assert.match(literal.regs,/x12\s+ddeeff0099aabbcc/);
    assert.match(literal.regs,/x13\s+0000000000000000/);
    assert.ok(literal.jitSteps>1_170_000);
    console.log(name,'SIMD literal loads passed',literal.jitSteps,'JIT steps');
    // 7*3+2 is exact. Dividing by 3 rounds and sets FPSR.IXC.
    const arithmetic=await page.evaluate(async()=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40080000n;
      const words=new Uint32Array([
        0xd2a00600,0xd5181040,0xd5033fdf, // enable FP and SIMD
        0x528000e3,0x52800064,0x52800045, // w3=7, w4=3, w5=2
        0x0e020ca2, // dup v2.4h,w5
        0x1ee20060, // scvtf h0,w3
        0x1ee30081, // ucvtf h1,w4
        0x5e79d846, // scvtf h6,h2
        0x1fc11807, // fmadd h7,h0,h1,h6
        0x1ee118e8, // fdiv h8,h7,h1
        0x4e083d09,0x4e083cea, // x9=quotient, x10=accumulation
        0xd53b442b, // mrs x11,fpsr
        0x17fffff8  // b .-32
      ]);
      if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
      m.setJit(8,1);
      const times=[];
      for(let i=0;i<8;i++){
        const t=performance.now();
        const stop=m.run(65536*9+(i?0:7));
        if(stop!=='Budget')throw Error(stop);
        if(i)times.push(performance.now()-t);
      }
      times.sort((a,b)=>a-b);
      return {ms:times[3],regs:m.registersText(),jitSteps:m.jitStats().jitSteps};
    });
    assert.ok(arithmetic.jitSteps>4_000_000);
    assert.match(arithmetic.regs,/x9\s+00000000000047ab/);
    assert.match(arithmetic.regs,/x10\s+0000000000004dc0/);
    assert.match(arithmetic.regs,/x11\s+0000000000000010/);
    console.log(name,'FP16 arithmetic loop passed. Median for 65,536 iterations',arithmetic.ms.toFixed(2),'ms');
    // Keep a short branch below promotion for the entire sample, then
    // exercise the same integer/flag sequence through the region JIT.
    for(const threshold of [1_000_000,8]){
      const integer=await page.evaluate(async threshold=>{
        const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
        const {exports}=await Emulator.instantiate(wasm);
        const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
        const address=0x40080000n;
        const words=new Uint32Array([
          0x91000421, // add x1,x1,#1
          0xf1000822, // subs x2,x1,#2
          0x9a1f0063, // adc x3,x3,xzr
          0x17fffffd  // b .-12
        ]);
        if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
        m.setJit(threshold,1);
        const times=[];
        for(let i=0;i<8;i++){
          const start=performance.now();
          if(m.run(4*65536)!=='Budget')throw Error('integer stop');
          if(i)times.push(performance.now()-start);
        }
        times.sort((a,b)=>a-b);
        return {ms:times[3],regs:m.registersText(),...m.jitStats()};
      },threshold);
      assert.match(integer.regs,/x1\s+0000000000080000/);
      assert.match(integer.regs,/x2\s+000000000007fffe/);
      assert.match(integer.regs,/x3\s+000000000007ffff/);
      if(threshold>8){
        assert.equal(integer.jitSteps,0);
        assert.ok(integer.frontHits>520_000);
      }else assert.ok(integer.jitSteps>2_000_000);
      console.log(name,threshold>8?'Cold':'JIT','integer and flags passed. Median for 65,536 iterations',integer.ms.toFixed(2),'ms');
    }
    // QuartzCore uses this two-lane estimate before its refinement steps.
    const estimate=await page.evaluate(async()=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40080000n;
      const words=new Uint32Array([
        0xd2a00600,0xd5181040,0xd5033fdf, // enable FP and SIMD
        0x52a81007, // mov w7,#0x40800000
        0x0e040ce7, // dup v7.2s,w7
        0x2ea1d8f0, // frsqrte v16.2s,v7.2s
        0x4e083e02, // umov x2,v16.d[0]
        0x17fffffe  // b .-8
      ]);
      if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
      m.setJit(8,1);
      const times=[];
      for(let i=0;i<8;i++){
        const start=performance.now();
        if(m.run(3*65536+(i?0:5))!=='Budget')throw Error('estimate stop');
        if(i)times.push(performance.now()-start);
      }
      times.sort((a,b)=>a-b);
      return {ms:times[3],regs:m.registersText(),steps:m.jitStats().jitSteps};
    });
    assert.ok(estimate.steps>1_500_000);
    assert.match(estimate.regs,/x2\s+3eff80003eff8000/);
    console.log(name,'FP32 inverse square root estimate passed. Median for 65,536 iterations',estimate.ms.toFixed(2),'ms');
    // Keep a hot load alongside repeated kernel invalidations. Only the
    // second loop addresses the page that supplies the data.
    for(const same of [false,true]){
      const cache=await page.evaluate(async same=>{
        const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
        const {exports}=await Emulator.instantiate(wasm);
        const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
        const address=0x40080000n;
        const words=new Uint32Array([
          0xd2b00005,0xd5182045,0xd5033fdf, // TCR_EL1, 4 KiB granules, then ISB
          0xd2a80201, // mov x1,#0x40100000
          0xd34cfc20, // lsr x0,x1,#12
          same?0x91000000:0x91000400, // add x0,x0,#0 or #1
          0xd28000e2, // mov x2,#7
          0xf9000022, // str x2,[x1]
          0xf9400022, // ldr x2,[x1]
          0x8b020063, // add x3,x3,x2
          0xd5088720, // tlbi vae1,x0
          0x17fffffd  // b .-12
        ]);
        if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
        m.setJit(8,1);
        if(m.run(4*65536+8)!=='Budget')throw Error('TLBI stop');
        const {hostLds,tlbiPartial}=m.jitStats();
        return {hostLds,tlbiPartial,regs:m.registersText()};
      },same);
      assert.match(cache.regs,/x3\s+0000000000070000/);
      console.log(name,same?'Same':'Adjacent','page TLBI, host loads',cache.hostLds);
      assert.ok(cache.tlbiPartial>65000);
      if(same)assert.ok(cache.hostLds>65000);
      else if(!args.length||name===args.at(-1))assert.equal(cache.hostLds,1);
    }
    await page.close();
  }
}finally{await browser.close();}
