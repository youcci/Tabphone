#!/bin/zsh
set -eu
folder=$(cat next/links-dir)
site=$(cat perf/endpoint)
for label in "$@"; do
  profile=${label%[0-9]}
  echo "Testing $label"
  direct=0; if [[ $profile == renderjit ]]; then direct=1; fi
  RENDER=$direct DIRECT=1 WEBGPU=1 node app/measure.mjs "$site/$profile.html" "$folder" "$folder/Tabphone.tps" >render/$label.log 2>&1 || { tail -8 render/$label.log; exit 1; }
  grep -E 'candidate|delivery|SwapEnd' render/$label.log|tail -4
done
