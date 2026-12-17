from pathlib import Path
src=Path('pathopt/ship.sh').read_text().replace('pathopt/trim-display','curve/arc-display').replace('pathopt/arm.log','curve/arm.log').replace('stretch/trim','stretch/arc').replace('pathopt/trim-first.log','curve/arc-first.log').replace('pathopt/trim-repeat.log','curve/arc-repeat.log').replace('pathopt/secondway-repeat.log','curve/trim-repeat.log').replace('cmp orbit/sys.rs','cmp curve/arc/sys.rs').replace('carryseed,blend','carryseed,shape,blend')
src=src.replace('python3 pathopt/wasm.py','''grep -q 'corner' stretch/arc-coverage.log
grep -q '351744' curve/verified.log
grep -q 'matches_arm_distance_and_normals ... ok' stretch/all.log
grep -q 'gradient_normalization_matches_arm_estimate_and_steps ... ok' stretch/all.log
grep -q 'half_boundaries_follow_arm_rounding ... ok' stretch/all.log
grep -q 'rejected_rows_do_not_replace_a_verified_result ... ok' stretch/all.log
for f in shape blend; do cmp "curve/arc/$f.rs" "Vetro/crates/vetro-machine/src/$f.rs"; done
python3 curve/wasm.py''').replace('trim-gate trim-coverage','arc-gate arc-coverage').replace('zsh pathopt/verify.sh','zsh curve/verify.sh')
Path('curve/ship.sh').write_text(src)
src=Path('pathopt/verify.sh').read_text().replace('stretch/trim','stretch/arc').replace("for rel in [", "for rel in ['Vetro/crates/vetro-machine/src/shape.rs',")
Path('curve/verify.sh').write_text(src)
s=Path('pathopt/wasm.py').read_text().replace('stretch/trim.html','stretch/arc.html').replace('stretch/secondway.html','stretch/trim.html').replace('pathopt/trim/','curve/arc/').replace('pathopt/start/','pathopt/trim/').replace('==2','==1')
Path('curve/wasm.py').write_text(s)
src=Path('pathopt/results.py').read_text().replace("Path('pathopt/'","Path('curve/'").replace("['secondway','trim']","['trim','arc']")
Path('curve/results.py').write_text(src)
