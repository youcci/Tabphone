set -eu
umask 077
export COMPOSITE=1
node app/check-arm64.mjs stretch/swift.html >chron/arm.log 2>&1 || { tail -16 chron/arm.log;exit 1; }
node app/check-display.mjs >chron/inner-display.log 2>&1 || { tail -14 chron/inner-display.log;exit 1; }
zsh chron/extra.sh
for t in {1..125}; do if [[ -f chron/regress.pass ]];then break;fi; sleep 1; done
WEBGPU=1 MILESTONE=1 CYCLES=3 VIS=1 node hinge/screen.mjs swift >stretch/swift-gate.log 2>&1 || { tail -14 stretch/swift-gate.log;exit 1; }
grep -E 'Median seconds|SwapEnd frames' stretch/swift-gate.log
DRAG_HOME=1 zsh lookup/run.sh swift-standalone
