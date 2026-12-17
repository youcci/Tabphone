from pathlib import Path
src=Path('app/measure.mjs').read_text()
boot=Path('stretch/bench.mjs').read_text()
boot=boot[boot.index("import http"):boot.index("assert.ok(/^http:")]
src=src.replace('const [url,folder,saved]=process.argv.slice(2);',boot)
src=src.replace("const opened=await wait('clock');", """const opened=await wait('clock');
      if(process.env.VIS&&i===cycles-1)await page.screenshot({path:'stretch/'+name+'-clock.png'});""")
src=src.replace("const closed=await wait('home');", """const closed=await wait('home');
      if(process.env.VIS&&i===cycles-1)await page.screenshot({path:'stretch/'+name+'-home.png'});""")
Path('stretch/qa.mjs').write_text(src)
Path('stretch/coverage.mjs').write_text(src.replace('Settled.tps','Interactive.tps'))
