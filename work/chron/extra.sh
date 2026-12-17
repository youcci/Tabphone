set -eu
umask 077
export WEBGPU=1
node chron/isolated.mjs >chron/browser.log 2>&1 || { tail -14 chron/browser.log;exit 1; }
d="$PWD/chron/launch"
mkdir -p "$d"
cp "Open Tabphone.command" "$d/"
cp stretch/swift.html "$d/Tabphone.html"
TMPDIR="$d" "$d/Open Tabphone.command" --serve-test >chron/serve.txt 2>chron/serve.err &
servepid=$!
for i in {1..100}; do if [[ -s chron/serve.txt ]];then break;fi; sleep 0.1; done
MERGES=1 HALF_SPANS=1 TINT=1 MATRIX=1 CORNERS=1 DIRECT=1 RENDER=1 LAYERS=1 node app/measure.mjs "$(cat chron/serve.txt)" inputs checkpoints/Interactive.tps >stretch/swift-coverage.log 2>&1 || { tail -16 stretch/swift-coverage.log;exit 1; }
wait "$servepid"
tail -7 stretch/swift-coverage.log
