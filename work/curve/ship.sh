#!/bin/zsh
set -eu
git -C Vetro diff --check
(cd Vetro; rustfmt +stable --edition 2024 --check --config skip_children=true crates/vetro-cpu/src/{exec,sys/step,sys/tests}.rs crates/vetro-mmu/src/{tlb,tests}.rs crates/vetro-jit/src/{sys,helper,state,driver,translate,translate/vec,translate/fp}.rs crates/vetro-jit-native/tests/{parity,sys_parity}.rs crates/vetro-machine/src/{machine/parallel,panel,panel_motion,carryseed,shape,blend,tint,board,machine}.rs tests/isa/tests/system_probe.rs)
cmp stretch/arc.html Tabphone.html
if grep -q MEASURE_RESULTS README.md;then exit 1;fi
grep -q 'pass 34' stretch/full-unit.log
grep -q 'fail 0' stretch/full-unit.log
grep -q 'late unmatched update' curve/arc-display.log
grep -q 'tlbi_forgets_grouped_transfers_in_both_ways ... ok' stretch/native.log
grep -q 'conflicting mixed transfer median' curve/arm.log
grep -q 'tlbi_by_asid_forgets_remapped_code_and_data ... ok' stretch/native.log
grep -q 'mixed_runs_match_each_writeback_and_fault ... ok' stretch/native.log
grep -q 'plain_register_steps_distinguish_branches_and_fallthrough ... ok' stretch/all.log
grep -q 'Median seconds for Clock' curve/arc-first.log
cmp curve/arc/sys.rs Vetro/crates/vetro-jit/src/sys.rs
cmp orbit/state.rs Vetro/crates/vetro-jit/src/state.rs
grep -q 'cross-region flags passed' curve/arm.log
grep -q 'conditional_registers_survive_skips_and_partial_loads ... ok' stretch/native.log
grep -q 'Median seconds for Clock' curve/arc-repeat.log
grep -q 'Median seconds for Clock' curve/trim-repeat.log
cmp pathopt/trim.rs Vetro/crates/vetro-jit/src/translate.rs
cmp orbit/thermal/exec.rs Vetro/crates/vetro-cpu/src/exec.rs
cmp orbit/thermal/step.rs Vetro/crates/vetro-cpu/src/sys/step.rs
cmp orbit/parallel.rs Vetro/crates/vetro-machine/src/machine/parallel.rs
grep -q 'corner' stretch/arc-coverage.log
grep -q '351744' curve/verified.log
grep -q 'matches_arm_distance_and_normals ... ok' stretch/all.log
grep -q 'gradient_normalization_matches_arm_estimate_and_steps ... ok' stretch/all.log
grep -q 'half_boundaries_follow_arm_rounding ... ok' stretch/all.log
grep -q 'rejected_rows_do_not_replace_a_verified_result ... ok' stretch/all.log
for f in shape blend; do cmp "curve/arc/$f.rs" "Vetro/crates/vetro-machine/src/$f.rs"; done
python3 curve/wasm.py
for name in arc-gate arc-coverage; do
  grep -q 'SwapEnd frames' "stretch/$name.log"
  if grep -Eq 'AssertionError|TimeoutError|Error:' "stretch/$name.log";then exit 1;fi
done
node app/build.mjs ../render/clean.html
cmp render/clean.html Tabphone.html
./make-source.sh
git -C Vetro apply --check --reverse ../release/Tabphone/changes.patch
echo "Source and release bundle checked"
if [[ "${1:-}" != --publish ]]; then exit; fi
cp stretch/arc-clock.png ../outputs/Tabphone-Clock.png
chmod 600 ../outputs/Tabphone-Clock.png
cp stretch/arc-home.png ../outputs/Tabphone-Home.png
chmod 600 ../outputs/Tabphone-Home.png
zsh deliver.sh
zsh curve/verify.sh
folder=$(TMPDIR="$PWD" "../outputs/Open Tabphone.command" --check)
cmp "$folder/Tabphone.tps" checkpoints/Settled.tps
for f in Image rootfs.img data.img; do test -r "$folder/$f"; done
echo "Packaged launcher checks passed"
