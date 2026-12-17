set -eu
umask 077
export CARGO_NET_OFFLINE=true
node rhythm/pace-test.mjs >rhythm/browser.log 2>&1 || { tail -12 rhythm/browser.log;exit 1; }
zsh rhythm/pace-rest.sh pace
DRAG=1 WEBGPU=1 DIRECT=1 node stretch/qa.mjs pace >rhythm/drag.log 2>&1 || { tail -18 rhythm/drag.log;exit 1; }
tail -3 rhythm/drag.log
