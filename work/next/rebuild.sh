#!/bin/zsh
set -eu
while ! grep -q 'timestamps stable' perf/pairednew.log; do sleep 2; done
date -u
LARGE=1 ./build.sh >next/build.log 2>&1 || { tail -30 next/build.log; exit 1; }
grep -E 'test result|^ℹ' next/build.log
date -u
zsh next/finalcheck.sh >next/checks.log 2>&1 || { tail -20 next/checks.log; exit 1; }
tail -20 next/checks.log
date -u
