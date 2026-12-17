set -eu
umask 077
export WEBGPU=1
node orbit/second/isolated.mjs >orbit/second/browser.log 2>&1 || { tail -14 orbit/second/browser.log;exit 1; }
HALF_SPANS=1 TINT=1 MATRIX=1 DIRECT=1 RENDER=1 LAYERS=1 node stretch/coverage.mjs secondway >stretch/secondway-coverage.log 2>&1 || { tail -16 stretch/secondway-coverage.log;exit 1; }
tail -6 stretch/secondway-coverage.log
