#!/bin/zsh
set -eu
umask 077
runner="./Open Tabphone.command"
folder=$(TMPDIR="$PWD" "$runner" --check)
cmp "$folder/Tabphone.tps" checkpoints/Interactive.tps
: >milestone/final-url
TMPDIR="$PWD" "$runner" --serve-test >milestone/final-url &
localpid=$!
for _ in {1..100}; do test -s milestone/final-url && break; sleep .1; done
site=$(cat milestone/final-url)
[[ "$site" == http://127.0.0.1:* ]]
testStatus=0
MILESTONE=1 DIRECT=1 WEBGPU=1 RENDER=1 node app/measure.mjs "$site" "$folder" "$folder/Tabphone.tps" >milestone/confirmed.log 2>&1 || testStatus=$?
wait $localpid
grep -E 'candidate|distinct|fps|maxGap|firstMs|tailMs|SwapEnd frames|AssertionError|Error' milestone/confirmed.log|tail -19
exit $testStatus
