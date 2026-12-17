from pathlib import Path
src=Path('lookup/base/check-arm64.mjs').read_text()
a=src.index('    const result=await page.evaluate')
b=src.index('    // Sparse and descending accesses')
calls=Path('lookup/scatter.mjs').read_text()
Path('lookup/micro.mjs').write_text(src[:a]+calls+'    await page.close();\n  }\n}finally{await browser.close()}\n')
Path('app/check-arm64.mjs').write_text(src[:b]+calls+src[b:])
