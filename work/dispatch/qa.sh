set -eu
umask 077
export COMPOSITE=1 LUMA=1
node app/check-arm64.mjs stretch/prism.html >dispatch/arm.log 2>&1 || { tail -16 dispatch/arm.log;exit 1; }
node app/check-display.mjs >dispatch/inner-display.log 2>&1 || { tail -14 dispatch/inner-display.log;exit 1; }
zsh dispatch/extra.sh
for t in {1..125}; do if [[ -f dispatch/regress.pass ]];then break;fi; sleep 1; done
test -f dispatch/regress.pass
WEBGPU=1 MILESTONE=1 CYCLES=3 VIS=1 node hinge/screen.mjs prism >stretch/prism-gate.log 2>&1 || { tail -14 stretch/prism-gate.log;exit 1; }
grep -E 'Median seconds|SwapEnd frames' stretch/prism-gate.log
zsh lookup/run.sh prism-first prism-repeat
DRAG_HOME=1 zsh lookup/run.sh prism-standalone
