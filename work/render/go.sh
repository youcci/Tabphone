#!/bin/zsh
set -eu
for i in {1..60};do test -s perf/renderjit.html && break; sleep 1; done
cmp Tabphone.html perf/renderjit.html
zsh render/ab.sh precomp1 renderjit1 renderjit2 precomp2 precomp3 renderjit3
RENDER=1 zsh next/finalcheck.sh >render/checks.log 2>&1 || { tail -12 render/checks.log; exit 1; }
python3 perf/roundtrip.py renderjit,rcrelease,ui >render/visual.log 2>&1
tail -2 perf/rcrelease.log |cut -c1-90
