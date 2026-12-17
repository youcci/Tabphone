from pathlib import Path
src=Path('chron/release/check-arm64.mjs').read_text()
t=Path('batchscan/check.txt').read_text()
Path('batchscan/check.mjs').write_text(src[:src.index('    const result=await page.evaluate')]+t+'''    await page.close();
  }
}finally{await browser.close();}
''')
