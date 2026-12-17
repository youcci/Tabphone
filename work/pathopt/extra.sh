set -eu
umask 077
export WEBGPU=1
node pathopt/isolated.mjs >pathopt/browser.log 2>&1 || { tail -14 pathopt/browser.log;exit 1; }
HALF_SPANS=1 TINT=1 MATRIX=1 DIRECT=1 RENDER=1 LAYERS=1 node stretch/coverage.mjs trim >stretch/trim-coverage.log 2>&1 || { tail -16 stretch/trim-coverage.log;exit 1; }
tail -6 stretch/trim-coverage.log
