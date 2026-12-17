set -eu
umask 077
export CARGO_NET_OFFLINE=true
node sprint/isolated.mjs >sprint/browser.log 2>&1 || { tail -12 sprint/browser.log;exit 1; }
zsh rhythm/qa.sh swift
DRAG=1 WEBGPU=1 DIRECT=1 node stretch/qa.mjs swift >sprint/drag.log 2>&1 || { tail -18 sprint/drag.log;exit 1; }
tail -3 sprint/drag.log
