set -eu
umask 077
runner="./Open Tabphone.command"
folder=$(TMPDIR="$PWD" "$runner" --check)
cmp "$folder/Tabphone.tps" checkpoints/Interactive.tps
: >engine/repeat-url
TMPDIR="$PWD" "$runner" --serve-test >engine/repeat-url &
localpid=$!
for _ in {1..100}; do test -s engine/repeat-url && break; sleep .1; done
site=$(cat engine/repeat-url)
[[ "$site" == http://127.0.0.1:* ]]
CYCLES=3 LAYERS=1 DIRECT=1 WEBGPU=1 MATRIX=1 RENDER=1 node app/measure.mjs "$site" "$folder" "$folder/Tabphone.tps" >engine/repeat.log 2>&1 || { tail -12 engine/repeat.log; exit 1; }
wait $localpid
grep -E 'candidate|fps|Median seconds|SwapEnd frames' engine/repeat.log
