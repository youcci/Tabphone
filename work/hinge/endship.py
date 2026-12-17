from pathlib import Path
src=Path('sprint/ship.sh').read_text().replace('stretch/swift.html','stretch/steady.html').replace('rhythm/swift-ready-','stretch/steady-').replace('zsh sprint/verify.sh','zsh hinge/endverify.sh').replace('crates/vetro-jit/src/{sys','crates/vetro-mmu/src/{tlb,tests}.rs crates/vetro-jit/src/{sys')
src=src.replace('for name in gate coverage; do','''grep -q 'pass 34' hinge/end-tests.log
grep -q 'fail 0' hinge/end-tests.log
grep -q 'late unmatched update' hinge/steady-display.log
grep -q 'ASIDE1 1.*resolutions 0' hinge/arm-ab.log
grep -q 'tlbi_by_asid_forgets_remapped_code_and_data ... ok' hinge/remap.log
grep -q 'Median seconds for Clock' stretch/steady-strict.log
cmp hinge/candidate.rs Vetro/crates/vetro-jit/src/sys.rs
cmp hinge/parallel.rs Vetro/crates/vetro-machine/src/machine/parallel.rs
cmp hinge/candidate.wasm Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm
python3 hinge/wasm.py
for name in steady-gate asid-coverage; do''').replace('stretch/swift-$name','stretch/$name')
Path('hinge/endship.sh').write_text(src)
src=Path('sprint/verify.sh').read_text().replace('rhythm/swift-ready-','stretch/steady-').replace("['Vetro/web/node/vetro.mjs'","['Vetro/crates/vetro-mmu/src/tests.rs','Vetro/web/node/vetro.mjs'")
Path('hinge/endverify.sh').write_text(src)
