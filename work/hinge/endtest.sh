set -eu
umask 077
export WEBGPU=1
node app/check-display.mjs >hinge/steady-display.log 2>&1 || { tail -18 hinge/steady-display.log;exit 1; }
node app/check-cadence.mjs >hinge/steady-rate.log 2>&1
REALTIME=1 CYCLES=3 node stretch/qa.mjs steady >stretch/steady-strict.log 2>&1 && echo 'All realtime checks passed' || echo 'Realtime checks failed'
grep -E '│ [012]|Median seconds|SwapEnd frames|maxGapMs' stretch/steady-strict.log
CYCLES=3 MILESTONE=1 VIS=1 node hinge/screen.mjs steady >stretch/steady-gate.log 2>&1 || { tail -18 stretch/steady-gate.log;exit 1; }
grep -E '│ [012]|Median seconds|SwapEnd frames|maxGapMs' stretch/steady-gate.log
