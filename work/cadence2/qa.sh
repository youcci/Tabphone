set -eu
umask 077
export COMPOSITE=1 LUMA=1
node app/check-arm64.mjs stretch/folio.html >cadence2/arm.log 2>&1 || { tail -16 cadence2/arm.log;exit 1; }
node app/check-display.mjs >cadence2/inner-display.log 2>&1 || { tail -14 cadence2/inner-display.log;exit 1; }
zsh cadence2/extra.sh
for t in {1..125}; do if [[ -f cadence2/regress.pass ]];then break;fi; sleep 1; done
test -f cadence2/regress.pass
WEBGPU=1 MILESTONE=1 CYCLES=3 VIS=1 node hinge/screen.mjs folio >stretch/folio-gate.log 2>&1 || { tail -14 stretch/folio-gate.log;exit 1; }
grep -E 'Median seconds|SwapEnd frames' stretch/folio-gate.log
zsh lookup/run.sh relay-baseone folio-first folio-repeat relay-basetwo
DRAG_HOME=1 zsh lookup/run.sh folio-standalone
