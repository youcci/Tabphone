from pathlib import Path
src=Path('hinge/endship.sh').read_text().replace('steady','thermal').replace('hinge/thermal','orbit/thermal').replace('crates/vetro-mmu/src/{tlb,tests}.rs', 'crates/vetro-cpu/src/{exec,sys/step,sys/tests}.rs crates/vetro-mmu/src/{tlb,tests}.rs')
src=src.replace('hinge/end-tests.log','stretch/full-unit.log').replace('hinge/endverify.sh','orbit/verify.sh').replace('asid-coverage','thermal-coverage')
src=src[:src.index("grep -q 'ASIDE1")] + '''grep -q 'mixed transfer median' orbit/thermal-compare.log
grep -q 'tlbi_by_asid_forgets_remapped_code_and_data ... ok' stretch/native.log
grep -q 'mixed_runs_match_each_writeback_and_fault ... ok' stretch/native.log
grep -q 'plain_register_steps_distinguish_branches_and_fallthrough ... ok' stretch/all.log
grep -q 'Median seconds for Clock' stretch/thermal-strict.log
cmp orbit/sys.rs Vetro/crates/vetro-jit/src/sys.rs
cmp orbit/state.rs Vetro/crates/vetro-jit/src/state.rs
cmp orbit/fusion.rs Vetro/crates/vetro-jit/src/translate.rs
cmp orbit/thermal/exec.rs Vetro/crates/vetro-cpu/src/exec.rs
cmp orbit/thermal/step.rs Vetro/crates/vetro-cpu/src/sys/step.rs
cmp orbit/parallel.rs Vetro/crates/vetro-machine/src/machine/parallel.rs
python3 orbit/wasm.py
''' +src[src.index('for name in thermal-gate'):]
Path('orbit/ship.sh').write_text(src)
s=Path('hinge/endverify.sh').read_text().replace('steady','thermal').replace("for rel in [", "for rel in ['Vetro/crates/vetro-cpu/src/exec.rs','Vetro/crates/vetro-cpu/src/sys/tests.rs',")
Path('orbit/verify.sh').write_text(s)
