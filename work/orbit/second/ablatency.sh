set -eu
export WEBGPU=1 REALTIME=1 CYCLES=3
umask 077
for name in secondway thermal; do
  node stretch/qa.mjs "$name" >"orbit/second/$name-repeat.log" 2>&1 || grep -q 'Median seconds' "orbit/second/$name-repeat.log"
  grep -E '│ [012]|Median seconds|SwapEnd frames' "orbit/second/$name-repeat.log" |tail -5
done
