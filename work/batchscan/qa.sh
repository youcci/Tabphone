set -eu
umask 077
export COMPOSITE=1
node app/check-arm64.mjs stretch/lines.html >batchscan/arm.log 2>&1 || { tail -16 batchscan/arm.log;exit 1; }
node app/check-display.mjs >batchscan/inner-display.log 2>&1 || { tail -14 batchscan/inner-display.log;exit 1; }
zsh batchscan/extra.sh
for t in {1..125}; do if [[ -f batchscan/regress.pass ]];then break;fi; sleep 1; done
WEBGPU=1 MILESTONE=1 CYCLES=3 VIS=1 node hinge/screen.mjs lines >stretch/lines-gate.log 2>&1 || { tail -14 stretch/lines-gate.log;exit 1; }
grep -E 'Median seconds|SwapEnd frames' stretch/lines-gate.log
zsh lookup/run.sh lines-first lines-repeat
DRAG_HOME=1 zsh lookup/run.sh lines-standalone
