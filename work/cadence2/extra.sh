set -eu
umask 077
export WEBGPU=1
node cadence2/isolated.mjs >cadence2/browser.log 2>&1 || { tail -14 cadence2/browser.log;exit 1; }
d="$PWD/cadence2/launch"
mkdir -p "$d"
cp "Open Tabphone.command" "$d/"
cp stretch/folio.html "$d/Tabphone.html"
TMPDIR="$d" "$d/Open Tabphone.command" --serve-test >cadence2/serve.txt 2>cadence2/serve.err &
servepid=$!
for i in {1..100}; do if [[ -s cadence2/serve.txt ]];then break;fi; sleep 0.1; done
MERGES=1 HALF_SPANS=1 TINT=1 MATRIX=1 CORNERS=1 DIRECT=1 RENDER=1 LAYERS=1 node app/measure.mjs "$(cat cadence2/serve.txt)" inputs checkpoints/Interactive.tps >stretch/folio-coverage.log 2>&1 || { tail -16 stretch/folio-coverage.log;exit 1; }
wait "$servepid"
tail -7 stretch/folio-coverage.log
