from pathlib import Path
src=Path('stretch/qa.mjs').read_text().replace('  assert.deepEqual(requests,[url]);',r"""  const corners=(await page.locator('#log').textContent()).split('\n').filter(l=>l.startsWith('[corners] '));
  console.log('Final corners',corners.at(-1));
  assert.deepEqual(requests,[url]);""")
Path('curve/qa.mjs').write_text(src)
