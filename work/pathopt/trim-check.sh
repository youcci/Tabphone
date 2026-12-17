set -eu
umask 077
export WEBGPU=1
for attempt in {1..180};do
  if [[ -f pathopt/trim-test.log ]];then break;fi
  sleep 1
done
LAYERS=1 CYCLES=3 node pathopt/trimsample.mjs trimsample >pathopt/trim-sample.log 2>&1 || { tail -10 pathopt/trim-sample.log|cut -c1-136;exit 1; }
python3 pathopt/trimsum.py
node app/check-display.mjs >pathopt/trim-display.log 2>&1 || { tail -18 pathopt/trim-display.log;exit 1; }
node app/check-cadence.mjs >pathopt/trim-rate.log 2>&1
for attempt in {1..125}; do
  if grep -q 'all.log:test result: ok' pathopt/trim-test.log; then break; fi
  if grep -q 'FAILED' pathopt/trim-test.log; then exit 1; fi
  sleep 1
done
for name in secondway trim;do
  REALTIME=1 CYCLES=3 node stretch/qa.mjs "$name" >pathopt/$name-repeat.log 2>&1 || grep -q 'Median seconds' pathopt/$name-repeat.log
  grep -E '│ [012]|Median seconds|SwapEnd frames' pathopt/$name-repeat.log|tail -5
done
CYCLES=3 MILESTONE=1 VIS=1 node hinge/screen.mjs trim >stretch/trim-gate.log 2>&1 || { tail -18 stretch/trim-gate.log;exit 1; }
grep -E '│ [012]|Median seconds|SwapEnd frames' stretch/trim-gate.log
zsh pathopt/extra.sh
