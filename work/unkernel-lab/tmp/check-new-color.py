from pathlib import Path
p=Path('../app/check-fixed.mjs')
s=Path('tmp/gamma0/check-fixed.mjs').read_text()
s=s.replace("import {chromium}", "import {readFileSync} from 'node:fs';\nimport {chromium}")
s=s.replace("  const results=await page.evaluate(async()=>{", """  const compiler=process.env.METAL_COMPILER?readFileSync(process.env.METAL_COMPILER).toString('base64'):null;
  const results=await page.evaluate(async compiler=>{""")
s=s.replace("Uint8Array.fromBase64(document.getElementById", "Uint8Array.fromBase64(compiler||document.getElementById")
s=s.replace("    return results;\n  });","    return results;\n  },compiler);")
s=s.replace("      ['angularUV',{49:2}]", """      ['angularUV',{49:2}],
      // Two packed transfer programs with one and two conditional arms.
      ['gammaPiecewise',{8:1,10:1,21:1,23:1,36:32,57:3,59:0x030102}],
      ['gammaOffset',{8:1,10:1,21:1,23:1,36:32,57:3,59:0x040102}]""")
s=s.replace("      if(mode===4){\n","""      const transfer=key==='gammaPiecewise'||key==='gammaOffset';
      if(mode===4){
        if(transfer&&(pipe.colorBytes!==(key==='gammaPiecewise'?136:144)||pipe.gamma||!pipe.noise))
          throw Error('piecewise color bindings');\n""")
s=s.replace("if(key!=='gammaRGB'){","if(key!=='gammaRGB'&&!transfer){").replace("if(mode===2||key==='gammaRGB'){","if(mode===2||key==='gammaRGB'||transfer){")
s=s.replace("      if(key==='gammaRGB'){","""      if(transfer){
        // Identity power and matrix, followed by max(channel - 3/8, 0).
        // The second program adds 1/4 to both arms. Only red clears
        // the threshold. Neither program should adjust alpha.
        const data=new DataView(contents.buffer);
        const row=(i,values)=>values.forEach((v,j)=>data.setFloat16(576+i*8+j*2,v,true));
        contents.fill(0,128);
        row(0,[1,1,1,1]);
        row(7,[1,0,0,0]);row(8,[0,1,0,0]);row(9,[0,0,1,0]);
        row(14,[1,1,1,1]);row(15,[1,1,1,1]);
        row(16,[-.375,-.375,-.375,-.375]);row(17,[.25,.25,.25,.25]);
        gpu.queue.writeBuffer(raw,0,contents);
        render.fragment.set(4,[3,576]);render.fragment.set(5,[3,560]);
        render.textures.set(9,input);
      }
      if(key==='gammaRGB'){""")
s=s.replace("}else if(pixel!==", """}else if(transfer){
          const expected=key==='gammaPiecewise'?0xff000020:0xff404060;
          for(let y=0;y<32;y++)for(let x=0;x<32;x++){
            const px=pixels[y*64+x];
            if(px!==expected)results[key]='wrong transfer '+px.toString(16);
          }
        }else if(pixel!==""").replace("v==='ok').length,28","v==='ok').length,30")
p.write_text(s)
