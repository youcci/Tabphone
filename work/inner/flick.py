from pathlib import Path
src=Path('inner/drag.mjs').read_text().replace('      await page.waitForTimeout(17);', '''      await page.waitForTimeout(17);''').replace("const y=b.y+b.height*.72","const y=b.y+b.height*.51").replace('i<=28','i<=14').replace("const x=i=>b.x+b.width*(.78-.04*i);","const x=i=>b.x+b.width*(.726-.04*i);").replace("await page.waitForTimeout(process.env.TRACK_DRAG==='1'?8000:1800);","""for(let j=0;j<4;j++){
      await page.waitForTimeout(3750);
      await screen.screenshot({path:'inner/'+process.env.TAG+'-flick-'+j+'.png'});
    }""")
Path('inner/flick.mjs').write_text(src)
Path('inner/flick.sh').write_text(Path('inner/hold.sh').read_text().replace('inner/hold-', 'inner/flick-').replace('inner/hold.mjs','inner/flick.mjs').replace('for tag in inner stacklink','for tag in inner'))
