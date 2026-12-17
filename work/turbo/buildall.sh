#!/bin/zsh
set -eu
export CARGO_BUILD_JOBS=2 LARGE=1
nice -n 12 ./build.sh >turbo/build.log 2>&1 || { tail -16 turbo/build.log; exit 1; }
cp Tabphone.html perf/finaljit.html
python3 turbo/diag.py
node app/build.mjs ../perf/finalstats.html
cp turbo/prior/worker.mjs app/worker.mjs
node app/check-arm64.mjs perf/prevjit.html perf/finaljit.html >turbo/micro.log 2>&1
cat turbo/micro.log
