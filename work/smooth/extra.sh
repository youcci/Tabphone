set -eu
umask 077
export WEBGPU=1
node smooth/isolated.mjs >smooth/browser.log 2>&1 || { tail -14 smooth/browser.log;exit 1; }
d="$PWD/smooth/launch"
mkdir -p "$d"
cp "Open Tabphone.command" "$d/"
cp stretch/smooth.html "$d/Tabphone.html"
TMPDIR="$d" "$d/Open Tabphone.command" --serve-test >smooth/serve.txt 2>smooth/serve.err &
servepid=$!
for i in {1..100}; do if [[ -s smooth/serve.txt ]];then break;fi; sleep 0.1; done
MERGES=1 HALF_SPANS=1 TINT=1 MATRIX=1 CORNERS=1 DIRECT=1 RENDER=1 LAYERS=1 node app/measure.mjs "$(cat smooth/serve.txt)" inputs checkpoints/Interactive.tps >stretch/smooth-coverage.log 2>&1 || { tail -16 stretch/smooth-coverage.log;exit 1; }
wait "$servepid"
tail -7 stretch/smooth-coverage.log
