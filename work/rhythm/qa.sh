set -eu
umask 077
export WEBGPU=1
node app/check-arm64.mjs "stretch/$1.html" >"stretch/$1-arm.log" 2>&1 || { tail -12 "stretch/$1-arm.log";exit 1; }
node app/check-display.mjs >"stretch/$1-display.log" 2>&1 || { tail -15 "stretch/$1-display.log";exit 1; }
echo "CPU and display passed"
CYCLES=3 REALTIME=1 node stretch/qa.mjs "$1" >"stretch/$1-strict.log" 2>&1 && echo 'All realtime checks passed' || echo 'Realtime checks failed'
grep -E '│ [012]|Median seconds|SwapEnd frames|maxGapMs' "stretch/$1-strict.log"
CYCLES=3 MILESTONE=1 VIS=1 node stretch/qa.mjs "$1" >"stretch/$1-gate.log" 2>&1 || { tail -18 "stretch/$1-gate.log";exit 1; }
grep -E '│ [012]|Median seconds|SwapEnd frames|maxGapMs' "stretch/$1-gate.log"
HALF_SPANS=1 TINT=1 MATRIX=1 DIRECT=1 RENDER=1 LAYERS=1 node stretch/coverage.mjs "$1" >"stretch/$1-coverage.log" 2>&1 || { tail -18 "stretch/$1-coverage.log";exit 1; }
tail -5 "stretch/$1-coverage.log"
