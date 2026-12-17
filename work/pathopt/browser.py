from pathlib import Path
src=Path('pathopt/start/check-arm64.mjs').read_text()
a=src.index('    // Sparse and descending')
test=r'''    // A branch skips the only block using X2..X25 on 255 out of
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
'''
Path('app/check-arm64.mjs').write_text(src[:a]+test+src[a:])
Path('pathopt/quick.mjs').write_text(src[:src.index('    const result=await page.evaluate')]+test+src[src.rindex('    await page.close()'):])
