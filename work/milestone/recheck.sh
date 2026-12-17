#!/bin/zsh
set -eu
zsh milestone/native.sh >milestone/native4.log 2>&1 || { tail -18 milestone/native4.log;exit 1; }
grep '^test result' milestone/native4.log |awk '{n+=$4}END{print n,"passed"}'
git -C Vetro diff --check
(cd Vetro; rustfmt +stable --edition 2024 --check --config skip_children=true crates/vetro-{jit/src/{translate,state,sys},jit-native/src/lib,cpu/src/sys/step,machine/src/{board,machine,machine/parallel,panel,panel_motion}}.rs)
