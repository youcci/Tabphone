from pathlib import Path
src=Path('app/check-arm64.mjs').read_text()
a=src.index('    // Sparse and descending')
test=r'''    // Four independently translated regions consume one another's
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
'''
assert 'const flags=' not in src
Path('app/check-arm64.mjs').write_text(src[:a]+test+src[a:])
