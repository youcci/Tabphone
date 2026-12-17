#!/bin/zsh
set -eu
git -C Vetro diff --check
(cd Vetro; rustfmt +stable --edition 2024 --check --config skip_children=true crates/vetro-mmu/src/{tlb,tests}.rs crates/vetro-jit/src/{sys,helper,state,driver,translate,translate/vec,translate/fp}.rs crates/vetro-jit-native/tests/{parity,sys_parity}.rs crates/vetro-machine/src/{machine/parallel,panel,panel_motion,carryseed,blend,tint,board,machine}.rs tests/isa/tests/system_probe.rs)
cmp stretch/steady.html Tabphone.html
if grep -q MEASURE_RESULTS README.md;then exit 1;fi
grep -q 'pass 34' hinge/end-tests.log
grep -q 'fail 0' hinge/end-tests.log
grep -q 'late unmatched update' hinge/steady-display.log
grep -q 'ASIDE1 1.*resolutions 0' hinge/arm-ab.log
grep -q 'tlbi_by_asid_forgets_remapped_code_and_data ... ok' hinge/remap.log
grep -q 'Median seconds for Clock' stretch/steady-strict.log
cmp hinge/candidate.rs Vetro/crates/vetro-jit/src/sys.rs
cmp hinge/parallel.rs Vetro/crates/vetro-machine/src/machine/parallel.rs
cmp hinge/candidate.wasm Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm
python3 hinge/wasm.py
for name in steady-gate asid-coverage; do
  grep -q 'SwapEnd frames' "stretch/$name.log"
  if grep -Eq 'AssertionError|TimeoutError|Error:' "stretch/$name.log";then exit 1;fi
done
node app/build.mjs ../render/clean.html
cmp render/clean.html Tabphone.html
./make-source.sh
git -C Vetro apply --check --reverse ../release/Tabphone/changes.patch
echo "Source and release bundle checked"
if [[ "${1:-}" != --publish ]]; then exit; fi
cp stretch/steady-clock.png ../outputs/Tabphone-Clock.png
chmod 600 ../outputs/Tabphone-Clock.png
cp stretch/steady-home.png ../outputs/Tabphone-Home.png
chmod 600 ../outputs/Tabphone-Home.png
zsh deliver.sh
zsh hinge/endverify.sh
folder=$(TMPDIR="$PWD" "../outputs/Open Tabphone.command" --check)
cmp "$folder/Tabphone.tps" checkpoints/Settled.tps
for f in Image rootfs.img data.img; do test -r "$folder/$f"; done
echo "Packaged launcher checks passed"
