set -eu
umask 077
export COMPOSITE=1
node app/check-arm64.mjs stretch/span.html >ahead/arm.log 2>&1 || { tail -16 ahead/arm.log;exit 1; }
node app/check-display.mjs >ahead/inner-display.log 2>&1 || { tail -14 ahead/inner-display.log;exit 1; }
zsh ahead/extra.sh
WEBGPU=1 MILESTONE=1 CYCLES=3 VIS=1 node hinge/screen.mjs span >stretch/span-gate.log 2>&1 || { tail -14 stretch/span-gate.log;exit 1; }
grep -E 'Median seconds|SwapEnd frames' stretch/span-gate.log
zsh lookup/run.sh span-first span-repeat
