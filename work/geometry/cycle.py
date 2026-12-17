from pathlib import Path
s=Path('app/measure.mjs').read_text()
s=s.replace("const opened=await wait('clock');", "const opened=await wait('clock');").replace("      if(dragHome){","      await page.screenshot({path:'geometry/clock.png'});\n      if(dragHome){")
pos=s.index("      const closed=await wait('home');")+len("      const closed=await wait('home');")
s=s[:pos]+"""
      await page.waitForTimeout(5000);
      await page.screenshot({path:'geometry/home.png'});
      await screen.screenshot({path:'geometry/home-display.png'});
""" +s[pos:]
Path('geometry/cycle.mjs').write_text(s)
