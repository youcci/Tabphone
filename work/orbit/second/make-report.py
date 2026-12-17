from pathlib import Path
src=Path('orbit/second/docs.py').read_text()
s=src.replace("Path('README.md').write_text(src)",'''src=src.replace('### Mixed memory transfers and cold arithmetic', Path('orbit/second/comparison.md').read_text().strip()+'\\n\\n'+Path('orbit/second/conclusion.md').read_text().strip()+'\\n\\n### Mixed memory transfers and cold arithmetic')
src=src.replace("The current release passed 422 Rust library and system tests, 47 native JIT tests and 34 JavaScript tests including the large disk overlay. One separate native benchmark is marked ignored.\\n\\n","")
src=src.replace('### Earlier ARM64 address space tests','The current release passed 422 Rust library and system tests, 47 native JIT tests and 34 JavaScript tests including the large disk overlay. One separate native benchmark is marked ignored.\\n\\n### Earlier ARM64 address space tests')
src=src.replace("The next optimization targets are SpringBoard execution before the first layer update and backboardd compositing after it. The first requires profiling the ARM64 paths that run on a tap or swipe. The second can benefit from larger drawing operations that require fewer transfers back to Wasm.", "Before motion, the next CPU experiment should measure whether keeping more registers live across frequently repeated return paths saves time in SpringBoard. After motion, the main opportunity is to combine larger drawing operations in backboardd so fewer intermediate surfaces travel back to Wasm.")
Path('README.md').write_text(src)''')
Path('orbit/second/finalize.py').write_text(s)
