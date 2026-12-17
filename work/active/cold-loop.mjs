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
