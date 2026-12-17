#!/bin/zsh
set -eu
git -C Vetro diff --check
(cd Vetro; rustfmt +stable --edition 2024 --check --config skip_children=true crates/vetro-jit/src/{sys,helper,state,driver,translate,translate/vec,translate/fp}.rs crates/vetro-jit-native/tests/{parity,sys_parity}.rs crates/vetro-machine/src/{machine/parallel,panel,panel_motion,carryseed,blend,tint,board,machine}.rs tests/isa/tests/system_probe.rs)
cmp stretch/hinge.html Tabphone.html
grep -q 'pass 32' hinge/units.log
grep -q 'fail 0' hinge/units.log
grep -q 'drag and release swaps, delayed detach' hinge/display.log
python3 hinge/verify.py
node app/build.mjs ../render/clean.html
cmp render/clean.html Tabphone.html
./make-source.sh
git -C Vetro apply --check --reverse ../release/Tabphone/changes.patch
echo "Source and release bundle checked"
if [[ "${1:-}" != --publish ]]; then exit; fi
cp rhythm/swift-ready-clock.png ../outputs/Tabphone-Clock.png
chmod 600 ../outputs/Tabphone-Clock.png
cp rhythm/swift-ready-home.png ../outputs/Tabphone-Home.png
chmod 600 ../outputs/Tabphone-Home.png
zsh deliver.sh
zsh sprint/verify.sh
folder=$(TMPDIR="$PWD" "../outputs/Open Tabphone.command" --check)
cmp "$folder/Tabphone.tps" checkpoints/Settled.tps
for f in Image rootfs.img data.img; do test -r "$folder/$f"; done
echo "Packaged launcher checks passed"
