set -eu
umask 077
export WEBGPU=1
node relay/isolated.mjs >relay/browser.log 2>&1 || { tail -14 relay/browser.log;exit 1; }
d="$PWD/relay/launch"
mkdir -p "$d"
cp "Open Tabphone.command" "$d/"
cp stretch/stacklink.html "$d/Tabphone.html"
TMPDIR="$d" "$d/Open Tabphone.command" --serve-test >relay/serve.txt 2>relay/serve.err &
servepid=$!
for i in {1..100}; do if [[ -s relay/serve.txt ]];then break;fi; sleep 0.1; done
HALF_SPANS=1 TINT=1 MATRIX=1 CORNERS=1 DIRECT=1 RENDER=1 LAYERS=1 node app/measure.mjs "$(cat relay/serve.txt)" inputs checkpoints/Interactive.tps >stretch/stacklink-coverage.log 2>&1 || { tail -16 stretch/stacklink-coverage.log;exit 1; }
wait "$servepid"
tail -7 stretch/stacklink-coverage.log
