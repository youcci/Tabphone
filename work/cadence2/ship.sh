#!/bin/zsh
set -eu
git -C Vetro diff --check
(cd Vetro; rustfmt +stable --edition 2024 --check --config skip_children=true crates/vetro-cpu/src/{exec,sys/step,sys/tests}.rs crates/vetro-mmu/src/{tlb,tests}.rs crates/vetro-jit/src/{sys,helper,state,driver,translate,translate/vec,translate/fp}.rs crates/vetro-jit-native/tests/{parity,sys_parity}.rs crates/vetro-machine/src/{machine/parallel,panel,panel_motion,carryseed,half,merge,composite,shape,blend,tint,board,machine}.rs tests/isa/tests/system_probe.rs)
cmp stretch/folio.html Tabphone.html
if grep -q MEASURE_RESULTS README.md;then exit 1;fi
grep -q 'pass 35' stretch/full-unit.log
grep -q 'fail 0' stretch/full-unit.log
grep -q 'late unmatched update' cadence2/inner-display.log
grep -q 'tlbi_forgets_grouped_transfers_in_both_ways ... ok' stretch/native.log
grep -q 'conflicting mixed transfer median' cadence2/arm.log
grep -q 'tlbi_by_asid_forgets_remapped_code_and_data ... ok' stretch/native.log
grep -q 'mixed_runs_match_each_writeback_and_fault ... ok' stretch/native.log
grep -q 'plain_register_steps_distinguish_branches_and_fallthrough ... ok' stretch/all.log
grep -q 'Median seconds for Clock' lookup/folio-first.log
cmp dispatch/release/sys.rs Vetro/crates/vetro-jit/src/sys.rs
cmp orbit/state.rs Vetro/crates/vetro-jit/src/state.rs
grep -q 'cross-region flags passed' cadence2/arm.log
grep -q 'conditional_registers_survive_skips_and_partial_loads ... ok' stretch/native.log
grep -q 'Median seconds for Clock' lookup/folio-repeat.log
grep -q 'Median seconds for Clock' lookup/stacklink-repeat.log
cmp cadence2/final.rs Vetro/crates/vetro-jit/src/translate.rs
cmp orbit/thermal/exec.rs Vetro/crates/vetro-cpu/src/exec.rs
cmp orbit/thermal/step.rs Vetro/crates/vetro-cpu/src/sys/step.rs
cmp span/release/parallel.rs Vetro/crates/vetro-machine/src/machine/parallel.rs
grep -q 'corner' stretch/folio-coverage.log
grep -q '351744' curve/verified.log
grep -q 'matches_arm_distance_and_normals ... ok' stretch/all.log
grep -q 'gradient_normalization_matches_arm_estimate_and_steps ... ok' stretch/all.log
grep -q 'half_boundaries_follow_arm_rounding ... ok' stretch/all.log
grep -q 'rejected_rows_do_not_replace_a_verified_result ... ok' stretch/all.log
for f in half merge shape; do cmp "ahead/release/$f.rs" "Vetro/crates/vetro-machine/src/$f.rs"; done
grep -q 'nested_link_and_stack_survive_faults_and_dispatcher_exits ... ok' stretch/native.log
grep -q 'stack link median' cadence2/arm.log
grep -q 'register link median' cadence2/arm.log
grep -q 'second_way_observes_alignment_and_faults ... ok' stretch/native.log
grep -q 'merge_matches_arm64_pixels_and_cumulative_flags ... ok' stretch/all.log
grep -q '524288' smooth/verified.log
grep -q 'packed_color_and_mask_rounding ... ok' stretch/all.log
grep -q '16,777,216 masked channel combinations' cadence2/pixels.log
grep -q 'masked pixels in Wasm' stretch/folio-coverage.log
test "$(grep -c '10 rejection cases clean' ahead/row.log)" = 3
grep -q '65536' cadence2/browser.log
grep -q 'WebGPU table pixels' stretch/folio-coverage.log
grep -q 'nested_branches_preserve_limits_and_faults ... ok' stretch/native.log
grep -q 'nested loops median' cadence2/arm.log
cmp dispatch/release/sys_parity.rs Vetro/crates/vetro-jit-native/tests/sys_parity.rs
cmp dispatch/release/check-arm64.mjs app/check-arm64.mjs
cmp dispatch/release/check-atomics.mjs app/check-atomics.mjs
cmp dispatch/release/jit.md Vetro/docs/specs/jit.md
cmp cadence2/release/folio.html Tabphone.html
grep -q 'sparse_blocks_preserve_registers_and_deferred_carry ... ok' stretch/native.log
grep -q 'conflicting_atomics_preserve_faults_and_monitors ... ok' stretch/native.log
grep -q 'vector link median' cadence2/arm.log
grep -q 'Threaded conflicting atomics' cadence2/browser.log
grep -q 'Median seconds for Clock' lookup/folio-standalone.log
grep -q 'sampling_preserves_flags_overlap_and_faults ... ok' stretch/native.log
grep -q 'fixed-point sampling median' cadence2/arm.log
for f in blend composite; do cmp "dispatch/release/$f.rs" "Vetro/crates/vetro-machine/src/$f.rs"; done
grep -q 'vector_fill_preserves_carry_lanes_and_faults ... ok' stretch/native.log
grep -q 'vector fill median' cadence2/arm.log
grep -q 'luma_blend_matches_each_integer_rounding_step ... ok' stretch/all.log
grep -q 'lumaEntries: 65536' cadence2/browser.log
grep -q '65,536 luma and alpha pairs' cadence2/pixels.log
grep -q '15 rejection cases clean' dispatch/row.log
for k in first repeat standalone;do grep -q 'Last worker sample .luma. .* WebGPU table pixels, 0 Wasm table pixels' lookup/folio-$k.log;done
grep -q 'workers_return_distinct_starts_and_receive_the_combined_hints ... ok' stretch/all.log
grep -q 'worker_hint_limit_includes_high_addresses_on_wasm32 ... ok' stretch/all.log
grep -q 'large multi-core saves' stretch/full-unit.log
grep -q 'hot_starts_survive_parallel_switches ... ok' cadence2/hot.log
cmp span/release/check-save.mjs app/check-save.mjs
cmp span/release/measure.mjs app/measure.mjs
grep -q 'New checkpoint completed Clock and Home' cadence2/folio-resave.log
cmp span/release/checkpoint.mjs app/checkpoint.mjs
cmp span/release/tests.mjs app/tests.mjs
grep -q 'region_page_index_distinguishes_holes_and_joins ... ok' stretch/all.log
grep -q 'page_index_splits_long_runs_and_stops_before_wrap ... ok' stretch/all.log
python3 cadence2/wasm.py
for name in folio-gate folio-coverage; do
  grep -q 'SwapEnd frames' "stretch/$name.log"
  if grep -Eq 'AssertionError|TimeoutError|Error:' "stretch/$name.log";then exit 1;fi
done
node app/build.mjs ../render/clean.html
cmp render/clean.html Tabphone.html
./make-source.sh
grep -q 'diff --git a/crates/vetro-machine/src/composite.rs' release/Tabphone/changes.patch
git -C Vetro apply --check --reverse ../release/Tabphone/changes.patch
echo "Source and release bundle checked"
if [[ "${1:-}" != --publish ]]; then exit; fi
cp stretch/folio-clock.png ../outputs/Tabphone-Clock.png
chmod 600 ../outputs/Tabphone-Clock.png
cp stretch/folio-home.png ../outputs/Tabphone-Home.png
chmod 600 ../outputs/Tabphone-Home.png
zsh deliver.sh
zsh cadence2/verify.sh
folder=$(TMPDIR="$PWD" "../outputs/Open Tabphone.command" --check)
cmp "$folder/Tabphone.tps" checkpoints/Settled.tps
for f in Image rootfs.img data.img; do test -r "$folder/$f"; done
echo "Packaged launcher checks passed"
