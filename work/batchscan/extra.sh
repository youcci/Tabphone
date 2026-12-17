set -eu
umask 077
export WEBGPU=1
node batchscan/isolated.mjs >batchscan/browser.log 2>&1 || { tail -14 batchscan/browser.log;exit 1; }
d="$PWD/batchscan/launch"
mkdir -p "$d"
cp "Open Tabphone.command" "$d/"
cp stretch/lines.html "$d/Tabphone.html"
TMPDIR="$d" "$d/Open Tabphone.command" --serve-test >batchscan/serve.txt 2>batchscan/serve.err &
servepid=$!
for i in {1..100}; do if [[ -s batchscan/serve.txt ]];then break;fi; sleep 0.1; done
MERGES=1 HALF_SPANS=1 TINT=1 MATRIX=1 CORNERS=1 DIRECT=1 RENDER=1 LAYERS=1 node app/measure.mjs "$(cat batchscan/serve.txt)" inputs checkpoints/Interactive.tps >stretch/lines-coverage.log 2>&1 || { tail -16 stretch/lines-coverage.log;exit 1; }
wait "$servepid"
tail -7 stretch/lines-coverage.log
