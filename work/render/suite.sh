#!/bin/zsh
set -eu
for i in {1..225};do if test -s render/rowjit2.log && grep -q '^Last worker sample' render/rowjit2.log;then break;fi;sleep 1;done
grep -q '^Last worker sample' render/rowjit2.log || { tail -5 render/rowjit2.log; exit 1; }
sleep 1
RENDER=1 zsh render/finalcheck2.sh >render/checks2.log 2>&1 || { tail -15 render/checks2.log; exit 1; }
sed -n '/^Display WebGPU/,$p' render/checks2.log >render/rowjit3.log
python3 render/metrics.py
