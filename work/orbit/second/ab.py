from pathlib import Path
src=Path('app/check-arm64.mjs').read_text()
a=src.index('    // Integer, scalar')
b=src.index('    // Save 16 X registers')
t=src[a:b].replace('for(const offset of [0,0xfe0,0xfc0])','for(const offset of [0,-1,0xfe0,0xfc0])').replace('        words[4]=','''        if(offset===-1){
          // Alternate two guest pages 4 MiB apart, sharing a TLB slot.
          words.splice(9,0,0xd26a0021); // eor x1,x1,#0x400000
          words[words.length-1]--;
          offset=0;
        }
        words[4]=''').replace('      assert.ok(mixed.jitSteps', '      const origin=0x40100000+Math.max(0,offset);\n      assert.ok(mixed.jitSteps').replace('0x40100018+offset','origin+24').replace('0x40100000+offset','origin').replace("      if(!offset)console.log(name,'mixed transfer", "      if(offset<=0)console.log(name,offset?'conflicting':'direct','mixed transfer")
Path('orbit/check-way.mjs').write_text(src[:a]+t+src[b:])
r=src[:src.index('    const result=await page.evaluate')]+t+src[src.rindex('    await page.close()'):]
Path('orbit/check-quick.mjs').write_text(r)
