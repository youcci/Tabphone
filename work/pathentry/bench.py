from pathlib import Path
src=Path('app/check-arm64.mjs').read_text()
a=src.index('    const result=await page.evaluate')
b=src.rindex('    await page.close()')
Path('pathentry/check.mjs').write_text(src[:a]+Path('pathentry/letters.mjs').read_text()+src[b:])
