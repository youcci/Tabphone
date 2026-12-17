    // Exercise the real system instruction and JIT invalidation log. With
    // identity translation there are no wide block entries to invalidate.
    const tlbi=await page.evaluate(async()=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40080000n;
      const words=new Uint32Array([0xd5088720,0x91000400,0x17fffffe]); // tlbi vae1,x0 / add x0,x0,#1 / b .-8
      if(!m.loadRaw(address,new Uint8Array(words.buffer),address))throw Error('loadRaw');
      m.setJit(8,1);
      const times=[];
      for(let i=0;i<8;i++){
        const t=performance.now();
        const stop=m.run(3*65536);
        if(stop!=='Budget')throw Error(stop);
        if(i)times.push(performance.now()-t);
      }
      times.sort((a,b)=>a-b);
      return {ms:times[3],regs:m.registersText(),partial:m.jitStats().tlbiPartial};
    });
    assert.match(tlbi.regs,/x0\s+0000000000080000/);
    assert.ok(tlbi.partial>500_000,String(tlbi.partial));
    console.log(name,'EL1 page invalidation loop passed. Median for 65,536 iterations',tlbi.ms.toFixed(2),'ms');
