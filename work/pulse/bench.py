from pathlib import Path
p=Path('app/check-arm64.mjs')
s=Path('pulse/orig/check-arm64.mjs').read_text()
i=s.index('    // Cycle through 32 instruction')
j=s.index('    // A branch skips',i)
t=s[i:j]
t=t.replace('    // ASID or a different one every lap. Identity mapping makes the','    // ASID, another ASID, one code page or a nearby data page.\n    // Identity mapping makes the')
t=t.replace('for(const asid of [0,1]){','for(const target of [0,1,"code","adjacent"]){').replace('async asid=>','async target=>')
t=t.replace('        words.set([0xd2b0000a,','''        const byPage=typeof target==='string';
        const page=Number(address>>12n)+(target==='code'?7:blocks);
        const invalidation=byPage?
          [0xd2a00009|((page>>>16)<<5), // movz x9,#upper,lsl #16
           0x91000129|((page&0xffff)<<10), // add x9,x9,#lower
           0xd5088729]: // tlbi vae1,x9
          [0xd2e00009|(target<<5), // movz x9,#asid,lsl #48
           0xd5088749]; // tlbi aside1,x9
        const first=2+invalidation.length;
        words.set([0xd2b0000a,''')
t=t.replace('                   0xd2e00009|(asid<<5), // movz x9,#asid,lsl #48\n                   0xd5088749]); // tlbi aside1,x9','                   ...invalidation]);')
t=t.replace('i*stride:4','i*stride:first').replace('i===blocks-1?3:', 'i===blocks-1?first-1:').replace('(i?0:3)','(i?0:first-1)').replace('},asid);','},target);')
t=t.replace("name,'ASIDE1',asid,", "name,typeof target==='string'?'VAE1':'ASIDE1',target,")
t=t.replace('if(asid===0)assert.ok(cache.resolveHits>450000);','''if(target===0)assert.ok(cache.resolveHits>450000);
        else if(target==='code')assert.ok(cache.resolveHits>15000&&cache.resolveHits<18000,cache.resolveHits);''')
p.write_text(s[:i]+t+s[j:])
