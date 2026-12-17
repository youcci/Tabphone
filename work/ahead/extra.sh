set -eu
umask 077
export WEBGPU=1
node ahead/isolated.mjs >ahead/browser.log 2>&1 || { tail -14 ahead/browser.log;exit 1; }
d="$PWD/ahead/launch"
mkdir -p "$d"
cp "Open Tabphone.command" "$d/"
cp stretch/span.html "$d/Tabphone.html"
TMPDIR="$d" "$d/Open Tabphone.command" --serve-test >ahead/serve.txt 2>ahead/serve.err &
servepid=$!
for i in {1..100}; do if [[ -s ahead/serve.txt ]];then break;fi; sleep 0.1; done
MERGES=1 HALF_SPANS=1 TINT=1 MATRIX=1 CORNERS=1 DIRECT=1 RENDER=1 LAYERS=1 node app/measure.mjs "$(cat ahead/serve.txt)" inputs checkpoints/Interactive.tps >stretch/span-coverage.log 2>&1 || { tail -16 stretch/span-coverage.log;exit 1; }
wait "$servepid"
tail -7 stretch/span-coverage.log
