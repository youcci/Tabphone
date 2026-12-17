set -eu
umask 077
export WEBGPU=1
node hinge/isolated.mjs >hinge/browser.log 2>&1 || { tail -14 hinge/browser.log;exit 1; }
for attempt in {1..100}; do
  if grep -q 'native.log:test result: ok' hinge/validate.log; then break; fi
  sleep 1
done
node app/check-cadence.mjs >hinge/rate.log 2>&1
CYCLES=3 REALTIME=1 node stretch/qa.mjs asid >stretch/asid-strict.log 2>&1 && echo 'All realtime checks passed' || echo 'Realtime checks failed'
grep -E '│ [012]|Median seconds|SwapEnd frames|maxGapMs' stretch/asid-strict.log
HALF_SPANS=1 TINT=1 MATRIX=1 DIRECT=1 RENDER=1 LAYERS=1 node stretch/coverage.mjs asid >stretch/asid-coverage.log 2>&1 || { tail -14 stretch/asid-coverage.log;exit 1; }
tail -5 stretch/asid-coverage.log
