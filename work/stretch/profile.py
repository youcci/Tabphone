from pathlib import Path
src=Path('stretch/bench.mjs').read_text()
a=Path('accel/profile.mjs').read_text()
profile=a[a.index('async function profileCores'):a.index('  const requests=[];')].replace('20500','15800')
src=src.replace('  const requests=[];',"""  const log=console.log;
  const file=arg=>'stretch/'+name+'-'+arg;
"""+profile+'  const requests=[];')
src=src.replace("      await page.mouse.click", "      const profileTask=profileCores();\n      await page.mouse.click").replace("const closed=await wait('home');","const closed=await wait('home');\n      await profileTask;").replace("console.log('TRACE',Math.round", "console.log('TRACE MOTION',Math.round")
Path('stretch/profile.mjs').write_text(src)
