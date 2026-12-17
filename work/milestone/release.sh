#!/bin/zsh
set -eu
git -C Vetro diff --check
(cd Vetro; rustfmt +stable --edition 2024 --check --config skip_children=true crates/vetro-jit/src/{sys,helper,state,translate}.rs crates/vetro-machine/src/{machine/parallel,panel,panel_motion,carryseed,blend,board,machine}.rs tests/isa/tests/system_probe.rs)
cmp perf/active-release.html Tabphone.html
node app/build.mjs ../render/clean.html
cmp render/clean.html Tabphone.html
./make-source.sh
git -C Vetro apply --check --reverse ../release/Tabphone/changes.patch
echo "Source and release bundle checked"
if [[ "${1:-}" != --publish ]]; then exit; fi
cp milestone/active-release-clock.png ../outputs/Tabphone-Clock.png
chmod 600 ../outputs/Tabphone-Clock.png
cp milestone/active-release-home.png ../outputs/Tabphone-Home.png
chmod 600 ../outputs/Tabphone-Home.png
zsh deliver.sh
zsh milestone/verify.sh
folder=$(TMPDIR="$PWD" "../outputs/Open Tabphone.command" --check)
cmp "$folder/Tabphone.tps" checkpoints/Settled.tps
for f in Image rootfs.img data.img; do test -r "$folder/$f"; done
echo "Packaged launcher checks passed"
