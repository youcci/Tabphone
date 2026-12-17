#!/bin/zsh
set -eu
zsh turbo/buildall.sh
while ! grep -q 'timestamps stable' perf/late1.log && pgrep -f '^node latency.mjs latejit' >/dev/null; do sleep 1; done
zsh turbo/ab.sh prevjit1 finaljit1 prevjit2 finaljit2 prevjit3 finaljit3
