from pathlib import Path
src=Path('relay/base/check-arm64.mjs').read_text()
a=src.index('    const result=await page.evaluate')
b=src.index('    const sparse=await page.evaluate')
c=src.index('    // Four independently translated')
calls=Path('relay/calls.mjs').read_text()
Path('relay/micro.mjs').write_text(src[:a]+calls+src[b:c]+'    await page.close();\n  }\n}finally{await browser.close()}\n')
Path('app/check-arm64.mjs').write_text(src[:c]+calls+src[c:])
