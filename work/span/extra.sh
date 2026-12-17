set -eu
umask 077
export WEBGPU=1
node span/isolated.mjs >span/browser.log 2>&1 || { tail -14 span/browser.log;exit 1; }
d="$PWD/span/launch"
mkdir -p "$d"
cp "Open Tabphone.command" "$d/"
cp stretch/relay.html "$d/Tabphone.html"
TMPDIR="$d" "$d/Open Tabphone.command" --serve-test >span/serve.txt 2>span/serve.err &
servepid=$!
for i in {1..100}; do if [[ -s span/serve.txt ]];then break;fi; sleep 0.1; done
MERGES=1 HALF_SPANS=1 TINT=1 MATRIX=1 CORNERS=1 DIRECT=1 RENDER=1 LAYERS=1 node app/measure.mjs "$(cat span/serve.txt)" inputs checkpoints/Interactive.tps >stretch/relay-coverage.log 2>&1 || { tail -16 stretch/relay-coverage.log;exit 1; }
wait "$servepid"
tail -7 stretch/relay-coverage.log
