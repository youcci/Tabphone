from pathlib import Path
src=Path('dispatch/base/check-merge.mjs').read_text()
s=src.replace("||'Tint pipeline unavailable'","||'Merge pipeline unavailable'").replace('    function test({data:{slot,cases}}){',"""    if(!q.pipelines?.[API.LUMA_TABLE]){
      const info=await d.createShaderModule({code:Bridge.lumaShader}).getCompilationInfo();
      throw Error(info.messages.map(x=>x.message).join('\\n')||'Luma pipeline unavailable');
    }
    function test({data:{slot,cases}}){""").replace('      postMessage({entries:expected.length/4,microseconds:us});',"""      actual[0]=256;
      const lumaUs=run(0,65536,API.LUMA_TABLE);
      if(!lumaUs)return postMessage({lumaFailed:true});
      for(let i=0;i<65536;i++){
        const a=i>>>8,y=i&255;
        const f=Math.floor((y+1)*y/256);
        const k=Math.floor((f+1)*f/256)+1;
        const want=k+65536*(256-Math.floor(a*k/256));
        if(actual[i]!==want)return postMessage({index:i,got:actual[i],want});
      }
      postMessage({entries:expected.length/4,microseconds:us,lumaEntries:65536,lumaUs});""").replace('  assert.equal(result.entries,65536);','  assert.equal(result.entries,65536);\n  assert.equal(result.lumaEntries,65536);').replace('QuartzCore merge table vs Wasm reference','QuartzCore merge and luma tables vs reference')
Path('app/check-merge.mjs').write_text(s)
