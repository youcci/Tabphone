from pathlib import Path
s=Path('app/check-tint.mjs').read_text()
s=s[s.index('import {chromium}'):]
s=s.replace('tint','merge').replace('TINT','MERGE_TABLE')
s=s[:s.index('      const memory=')]+'''      const memory=new WebAssembly.Memory({initial:16,maximum:16,shared:true});
      const run=API.blendImport(()=>memory,slot);
      const expected=new Uint32Array(Uint8Array.fromBase64(cases).buffer);
      const actual=new Uint32Array(memory.buffer);
      new Float32Array(memory.buffer)[0]=129/16384;
      const us=run(0,65536,API.MERGE_TABLE);
      if(!us)return postMessage({failed:true});
      for(let i=0;i<expected.length;i++){
        if(expected[i]!==actual[i])return postMessage({index:i>>2,word:i&3,got:actual[i],want:expected[i]});
      }
      postMessage({entries:expected.length/4,microseconds:us});
    }
'''+s[s.index('    const url='):]
s=s[:s.index("  console.log('QuartzCore")]+"""  console.log('QuartzCore merge table vs Wasm reference',result);
  assert.deepEqual(errors,[]);
  assert.equal(result.entries,65536);
}finally{await browser.close();}
"""
Path('app/check-merge.mjs').write_text(s)
Path('smooth/isolated.mjs').write_text(Path('relay/isolated.mjs').read_text().replace("'atomics','blend','matrix','tint'","'merge'"))
