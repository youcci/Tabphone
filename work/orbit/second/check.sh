set -eu
umask 077
export WEBGPU=1
node app/check-display.mjs >orbit/secondway-display.log 2>&1 || { tail -18 orbit/secondway-display.log;exit 1; }
node app/check-cadence.mjs >orbit/secondway-rate.log 2>&1
REALTIME=1 CYCLES=3 node stretch/qa.mjs secondway >stretch/secondway-strict.log 2>&1 && echo 'All realtime checks passed' || echo 'Realtime checks failed'
grep -E '│ [012]|Median seconds|SwapEnd frames|maxGapMs' stretch/secondway-strict.log
CYCLES=3 MILESTONE=1 VIS=1 node hinge/screen.mjs secondway >stretch/secondway-gate.log 2>&1 || { tail -18 stretch/secondway-gate.log;exit 1; }
grep -E '│ [012]|Median seconds|SwapEnd frames|maxGapMs' stretch/secondway-gate.log
