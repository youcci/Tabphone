from pathlib import Path
src=Path('app/measure.mjs')
s=Path('render/prior/measure.mjs').read_text()
s=s.replace("      assert.ok(+info.processedPixels>0);","""      assert.ok(+info.processedPixels>0);
      if(process.env.RENDER==='1'){
        for(const key of ['resamples','masks','packs'])assert.ok(+info[key]>0,'Missing GPU '+key);
        const stats=(await page.locator('#log').textContent()).split('\\n').filter(l=>l.startsWith('[render] '));
        assert.ok(stats.length,'Missing rendering counters');
        console.log('Last worker sample',stats.at(-1));
      }""")
src.write_text(s)
