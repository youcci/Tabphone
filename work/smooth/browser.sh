set -eu
umask 077
export WEBGPU=1
for t in {1..230};do
 if grep -q 'SwapEnd frames' lookup/smooth-repeat.log 2>/dev/null;then break;fi
 sleep 1
done
CYCLES=3 MILESTONE=1 VIS=1 node hinge/screen.mjs smooth >stretch/smooth-gate.log 2>&1 || { tail -18 stretch/smooth-gate.log;exit 1; }
grep -E '│ [012]|Median seconds|SwapEnd frames' stretch/smooth-gate.log
zsh smooth/extra.sh
node app/check-arm64.mjs stretch/smooth.html >smooth/arm.log 2>&1 || { tail -14 smooth/arm.log;exit 1; }
node app/check-display.mjs >smooth/smooth-display.log 2>&1 || { tail -14 smooth/smooth-display.log;exit 1; }
tail -1 smooth/smooth-display.log
node smooth/grid.mjs stretch/smooth.html >smooth/grid.log 2>&1 || { tail -12 smooth/grid.log|cut -c1-188;exit 1; }
tail -1 smooth/grid.log
node lookup/micro.mjs stretch/{stacklink,smooth,smooth,stacklink,stacklink,smooth}.html >smooth/micro.log
