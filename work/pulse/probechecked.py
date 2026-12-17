from pathlib import Path
p=Path('pulse/checked/benchmark-metal.mjs')
s=p.read_text()
s=s.replace('for (const stage of [\'page2\',\'library\',\'return\'])','for (const stage of [\'page2\',\'library\',\'return\'])')
s=s.replace('await page.waitForTimeout(5000);\n    const started', 'await page.waitForTimeout(13000);\n    const started')
s=s.replace('else await dragScreen(page,[0.84,0.72],[0.12,0.72]);','''else await dragScreen(page,[0.92,0.56],[0.055,0.56]);''')
s=s.replace('for(let i=0;i<35;i++)','for(let i=0;i<(stage==="library"?64:45);i++)')
s=s.replace("      if(stage==='return'&&await stockScreen(page,'home'))break;", """      if(stage==='return'&&await stockScreen(page,'home'))break;
      if(stage==='page2'&&i===25&&await stockScreen(page,'home')){
        await dragScreen(page,[0.92,0.42],[0.055,0.42]);
      }""")
p.write_text(s)
