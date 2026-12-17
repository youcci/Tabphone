from pathlib import Path
p=Path('app/check-blend.mjs')
s=p.read_text().replace('      postMessage({pixels,times});', '''      // Every finite binary16 value, including signed zeros and denormals.
      const source=new Uint16Array(memory.buffer),expected=[];
      for(let bits=0;bits<65536;bits++)if((bits&0x7c00)!==0x7c00){
        source[expected.length]=bits;
        expected.push(new Float16Array(memory.buffer,2*expected.length,1)[0]);
      }
      const converted=new Float32Array(memory.buffer);
      for(const size of [expected.length,257]){
        for(let i=0;i<size;i++)new Float16Array(memory.buffer,2*i,1)[0]=expected[i];
        if(!run(0,size,1))return postMessage({failed:size});
        for(let i=0;i<size;i++)if(!Object.is(expected[i],converted[i]))
          return postMessage({i,expected:expected[i],actual:converted[i]});
      }
      postMessage({pixels,times,converted:expected.length});''').replace('result.count,14','result.count,18').replace('for(const test of result.runs)assert.equal(test.pixels,147848);','for(const test of result.runs){assert.equal(test.pixels,147848);assert.equal(test.converted,63488);}')
p.write_text(s)
p=Path('app/check-display.mjs')
s=p.read_text().replace('  await page.evaluate(()=>display.device.destroy());', '''  for(const format of ['bgra8unorm','rgba16float']){
    await page.evaluate(format=>{
      const {pixels,w,h}=pattern();
      const rgb=new Uint8Array(pixels),half=format==='rgba16float';
      const stride=w*(half?8:4)+24;
      const out=new ArrayBuffer(h*stride-24);
      const dst=half?new Float16Array(out):new Uint8Array(out);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const i=(y*w+x)*4;
        const [r,g,b]=rgb.subarray(i,i+3);
        dst.set(half?[r/255,g/255,b/255,0]:[b,g,r,0],y*stride/dst.BYTES_PER_ELEMENT+x*4);
      }
      display.show({w,h,pixels:out,command:'SwapEnd',surface:24,swap:5,format,stride});
    },format);
    await check();
    assert.equal(await page.evaluate(()=>display.texture.format),format);
  }
  await page.evaluate(()=>display.device.destroy());''').replace('Verified WebGPU image','Verified RGBA, padded BGRA and RGhA swaps')
p.write_text(s)
p=Path('app/measure.mjs')
s=p.read_text().replace('    await wait(\'home\');','''    await wait('home');
    const info=await screen.evaluate(c=>({...c.dataset}));
    console.log('Final display and GPU commands',info);
    if(process.env.DIRECT==='1'){
      assert.equal(info.backend,'WebGPU');
      assert.ok(+info.swap>0 && +info.surface>0,'Expected a live SwapEnd');
      assert.ok(+info.blends>0,'Expected vImage source-over on WebGPU');
      assert.ok(+info.expansions>0,'Expected vImage half expansion on WebGPU');
      assert.ok(+info.processedPixels>0);
    }''')
p.write_text(s)
p=Path('latency.mjs')
s=p.read_text().replace("stats:['status','format','time','speed','reads','writes'].map(k=>el(k).innerText).join(' ')", """stats:['status','format','time','speed','reads','writes'].map(k=>el(k).innerText).join(' ')+' '+JSON.stringify(el('screen').dataset)""")
p.write_text(s)
