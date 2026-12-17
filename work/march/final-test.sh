set -eu
umask 077
export CARGO_NET_OFFLINE=true
node march/guard-isolated.mjs >march/guard-browser.log 2>&1 || { tail -12 march/guard-browser.log;exit 1; }
zsh stretch/qa.sh guard-release
DRAG=1 WEBGPU=1 DIRECT=1 node stretch/qa.mjs guard-release >march/drag.log 2>&1 || { tail -18 march/drag.log;exit 1; }
tail -3 march/drag.log
