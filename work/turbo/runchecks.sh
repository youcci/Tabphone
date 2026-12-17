#!/bin/zsh
set -eu
zsh next/finalcheck.sh >turbo/checks.log 2>&1 || { tail -18 turbo/checks.log; exit 1; }
folder=$(cat next/links-dir)
site=$(cat perf/endpoint)
for profile in prevjit finaljit; do
  DRAG=1 WEBGPU=1 node app/measure.mjs "$site/$profile.html" "$folder" "$folder/Tabphone.tps" >"turbo/drag-$profile.log" 2>&1 || { tail -9 "turbo/drag-$profile.log"; exit 1; }
  tail -1 "turbo/drag-$profile.log"
done
python3 perf/roundtrip.py finalstats,jitrelease,ui >turbo/visual.log 2>&1
tail -2 perf/jitrelease.log|cut -c1-90
