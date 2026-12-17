#!/bin/zsh
set -eu
umask 077
name="$1"
cpname="${2:-Interactive}"
runner="./Open Tabphone.command"
folder=$(TMPDIR="$PWD" "$runner" --check)
: >active/test-url
TMPDIR="$PWD" "$runner" --serve-test >active/test-url &
localpid=$!
for _ in {1..100}; do test -s active/test-url && break; sleep .1; done
site=$(cat active/test-url)
[[ "$site" == http://127.0.0.1:* ]]
testStatus=0
MILESTONE=1 DIRECT=1 WEBGPU=1 MATRIX=1 RENDER=1 node app/measure.mjs "$site" "$folder" "checkpoints/$cpname.tps" >"active/$name.log" 2>&1 || testStatus=$?
wait $localpid
grep -E 'candidate|distinct|fps|maxGap|firstMs|tailMs|SwapEnd frames|AssertionError|Error|guest work' "active/$name.log"|tail -20
exit $testStatus
