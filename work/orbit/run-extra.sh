set -eu
umask 077
export WEBGPU=1
node orbit/isolated.mjs >orbit/browser.log 2>&1 || { tail -14 orbit/browser.log;exit 1; }
HALF_SPANS=1 TINT=1 MATRIX=1 DIRECT=1 RENDER=1 LAYERS=1 node stretch/coverage.mjs thermal >stretch/thermal-coverage.log 2>&1 || { tail -16 stretch/thermal-coverage.log;exit 1; }
tail -6 stretch/thermal-coverage.log
