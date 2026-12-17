from pathlib import Path
src=Path('orbit/second/ship.sh').read_text().replace('secondway','trim').replace('orbit/second/candidate.rs','pathopt/trim.rs').replace('orbit/second/verify.sh','pathopt/verify.sh').replace('orbit/second/wasm.py','pathopt/wasm.py').replace('orbit/second/arms.log','pathopt/arm.log').replace('orbit/trim-display.log','pathopt/trim-display.log').replace('stretch/trim-strict.log','pathopt/trim-first.log')
src=src.replace('cmp pathopt/trim.rs', '''grep -q 'cross-region flags passed' pathopt/arm.log
grep -q 'conditional_registers_survive_skips_and_partial_loads ... ok' stretch/native.log
grep -q 'Median seconds for Clock' pathopt/trim-repeat.log
grep -q 'Median seconds for Clock' pathopt/secondway-repeat.log
cmp pathopt/trim.rs''')
Path('pathopt/ship.sh').write_text(src)
s=Path('orbit/second/verify.sh').read_text().replace('secondway','trim')
Path('pathopt/verify.sh').write_text(s)
s=Path('orbit/second/wasm.py').read_text().replace('stretch/secondway.html','stretch/trim.html').replace('stretch/steady.html','stretch/secondway.html').replace("Path('orbit/'","Path('pathopt/start/'").replace("Path('orbit/second/'","Path('pathopt/trim/'")
Path('pathopt/wasm.py').write_text(s)
