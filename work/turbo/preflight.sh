#!/bin/zsh
set -eu
git -C Vetro diff --check
(cd Vetro; rustfmt +stable --edition 2024 --check --config skip_children=true crates/vetro-jit/src/{sys,state,translate}.rs crates/vetro-machine/src/{machine,machine/parallel}.rs tests/isa/tests/system_probe.rs)
cmp perf/finaljit.html Tabphone.html
cmp app/worker.mjs turbo/prior/worker.mjs
node app/build.mjs ../turbo/clean.html
cmp turbo/clean.html Tabphone.html
./make-source.sh
git -C Vetro apply --check --reverse ../release/Tabphone/changes.patch
echo "Source and release bundle checked"
