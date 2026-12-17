set -eu
umask 077
export CARGO_NET_OFFLINE=true
node drive/isolated.mjs >drive/browser.log 2>&1 || { tail -12 drive/browser.log;exit 1; }
zsh stretch/qa.sh drive
DRAG=1 WEBGPU=1 DIRECT=1 node stretch/qa.mjs drive >drive/drag.log 2>&1 || { tail -18 drive/drag.log;exit 1; }
tail -3 drive/drag.log
