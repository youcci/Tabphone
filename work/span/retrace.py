from pathlib import Path
src=Path('span/timing.mjs').read_text()
s=Path('span/replay.mjs').read_text()
a="  await page.click('#start');"
b="  assert.deepEqual(requests,[url]);"
src=src.replace(a,s[s.index('  if(process.env.HINTS) {'):s.index(a)]+a).replace(b,s[s.index('  if(process.env.HINTS)assert'):s.index(b)]+b)
Path('span/retrace.mjs').write_text(src)
