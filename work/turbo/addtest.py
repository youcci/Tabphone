from pathlib import Path
p=Path('app/check-arm64.mjs')
s=Path('turbo/prior/check-arm64.mjs').read_text()
a=s.index('    await page.close();')
s=s[:a]+r'''    // Change the low table base between groups of unprivileged loads and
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
    assert.match(copy.regs,/pc\s+0000000040080014/);
    const n=2_560_000n;
    for(const [reg,expected] of [[1,n],[2,n],[3,0n],[4,n*(n+1n)/2n]]){
      const actual=copy.regs.match(new RegExp('x'+reg+'\\s+([0-9a-f]+)'));
      assert.ok(actual,copy.regs);
      assert.equal(BigInt('0x'+actual[1]),expected);
    }
    console.log(name,'EL1 copy loop passed. Median time per 2,000,000 instructions',copy.elapsed.toFixed(2),
      'ms. Slow loads/stores',copy.loads,copy.stores);
'''+s[a:]
p.write_text(s)
