set -eu
umask 077
export WEBGPU=1
node app/check-arm64.mjs stretch/{secondway,trim}.html >pathopt/arm.log 2>&1 || { tail -18 pathopt/arm.log;exit 1; }
grep -E 'sparse register|cross-region' pathopt/arm.log
for name in trim secondway; do
  WEBGPU=1 REALTIME=1 CYCLES=3 node stretch/qa.mjs "$name" >pathopt/$name-first.log 2>&1 || grep -q 'Median seconds' pathopt/$name-first.log
  grep -E '│ [012]|Median seconds|SwapEnd frames' pathopt/$name-first.log|tail -5
done
