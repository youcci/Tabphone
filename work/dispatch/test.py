from pathlib import Path
src=Path('batchscan/release/check-arm64.mjs').read_text()
t=Path('dispatch/check.txt').read_text()
Path('dispatch/check.mjs').write_text(src[:src.index('    const result=await page.evaluate')]+t+'''    await page.close();
  }
}finally{await browser.close();}
''')
