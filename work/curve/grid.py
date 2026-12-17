from pathlib import Path
src=Path('app/check-arm64.mjs').read_text()
s=src[:src.index('    const result=await page.evaluate')].replace("'../Vetro/","'../Vetro/")
s+='''    const fs=await import('node:fs');
    const data=['curve/program','curve/parity/target/wasm32-unknown-unknown/release/curveparity.wasm'].map(f=>fs.readFileSync(f).toString('base64'));
    const res=await page.evaluate(async([prog,accelerated])=>{
      const wasm=Uint8Array.fromBase64(document.getElementById('wasm').textContent);
      const {exports}=await Emulator.instantiate(wasm);
      const m=new Emulator.Machine(exports,{ramSize:64n<<20n,devices:0});
      const address=0x40080000n;
      if(!m.loadRaw(address,Uint8Array.fromBase64(prog),address))throw Error("loadRaw");
      m.setJit(8,1);
      const {instance:{exports:opt}}=await WebAssembly.instantiate(Uint8Array.fromBase64(accelerated));
      const ptr=opt.allocate();
      const sets=[[],[]];
      const check=opt.verify();
      if(check!==351744)throw Error('fresh and cached parity');
      const regs=()=>m.registersText().slice(0,220);
      for(let j=0;j<10;j++){
        const guest=()=>{
          const t=performance.now();
          const stop=m.run(11208225);
          if(stop!=='Budget')throw Error(stop+regs());
          if(j>=3)sets[0].push(performance.now()-t);
        };
        const fast=()=>{
          const t=performance.now();opt.grid(ptr);
          if(j>=3)sets[1].push(performance.now()-t);
        };
        if(j%2){fast();guest();}else{guest();fast();}
        if(!/pc\\s+0000000040080000/.test(regs()))throw Error(regs());
        const a=m.readPhys(address+8192n,262144);
        const b=new Uint8Array(opt.memory.buffer,ptr,262144);
        for(let i=0;i<b.length;i++)if(a[i]!==b[i])throw Error('mismatch '+i+' '+a[i]+' '+b[i]+' '+regs());
      }
      return {check,medians:sets.map(x=>x.sort((a,b)=>a-b)[3]),sets};
    },data);
    console.log(JSON.stringify(res));
    await page.close();
  }
}finally{await browser.close()}
'''
Path('curve/grid.mjs').write_text(s)
