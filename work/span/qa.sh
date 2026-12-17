set -eu
umask 077
export COMPOSITE=1 LUMA=1
node app/check-arm64.mjs stretch/relay.html >span/arm.log 2>&1 || { tail -16 span/arm.log;exit 1; }
node app/check-display.mjs >span/inner-display.log 2>&1 || { tail -14 span/inner-display.log;exit 1; }
zsh span/extra.sh
for t in {1..125}; do if [[ -f span/regress.pass ]];then break;fi; sleep 1; done
test -f span/regress.pass
WEBGPU=1 MILESTONE=1 CYCLES=3 VIS=1 node hinge/screen.mjs relay >stretch/relay-gate.log 2>&1 || { tail -14 stretch/relay-gate.log;exit 1; }
grep -E 'Median seconds|SwapEnd frames' stretch/relay-gate.log
zsh lookup/run.sh relay-first relay-repeat
DRAG_HOME=1 zsh lookup/run.sh relay-standalone
