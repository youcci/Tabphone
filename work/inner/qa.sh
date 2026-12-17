set -eu
umask 077
for t in {1..250};do
 if [[ -f inner/done ]];then break;fi
 sleep 1
done
node smooth/nested-browser.mjs stretch/{smooth,inner,inner,smooth,smooth,inner}.html >inner/bench.log 2>&1 || { tail -13 inner/bench.log;exit 1; }
cat inner/bench.log
node app/check-arm64.mjs stretch/inner.html >inner/arm.log 2>&1 || { tail -16 inner/arm.log;exit 1; }
node app/check-display.mjs >inner/inner-display.log 2>&1 || { tail -14 inner/inner-display.log;exit 1; }
zsh inner/extra.sh
WEBGPU=1 MILESTONE=1 CYCLES=3 VIS=1 node hinge/screen.mjs inner >stretch/inner-gate.log 2>&1 || { tail -14 stretch/inner-gate.log;exit 1; }
grep -E 'Median seconds|SwapEnd frames' stretch/inner-gate.log
zsh lookup/run.sh inner-first inner-repeat
