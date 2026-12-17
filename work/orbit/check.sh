set -eu
umask 077
export WEBGPU=1
node app/check-display.mjs >orbit/thermal-display.log 2>&1 || { tail -18 orbit/thermal-display.log;exit 1; }
node app/check-cadence.mjs >orbit/thermal-rate.log 2>&1
REALTIME=1 CYCLES=3 node stretch/qa.mjs thermal >stretch/thermal-strict.log 2>&1 && echo 'All realtime checks passed' || echo 'Realtime checks failed'
grep -E '│ [012]|Median seconds|SwapEnd frames|maxGapMs' stretch/thermal-strict.log
CYCLES=3 MILESTONE=1 VIS=1 node hinge/screen.mjs thermal >stretch/thermal-gate.log 2>&1 || { tail -18 stretch/thermal-gate.log;exit 1; }
grep -E '│ [012]|Median seconds|SwapEnd frames|maxGapMs' stretch/thermal-gate.log
