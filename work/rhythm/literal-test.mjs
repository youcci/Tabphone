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
