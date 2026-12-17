set -eu
umask 077
export WEBGPU=1
node curve/isolated.mjs >curve/browser.log 2>&1 || { tail -14 curve/browser.log;exit 1; }
d="$PWD/curve/launch"
mkdir -p "$d"
cp "Open Tabphone.command" "$d/"
cp stretch/arc.html "$d/Tabphone.html"
TMPDIR="$d" "$d/Open Tabphone.command" --serve-test >curve/serve.txt 2>curve/serve.err &
servepid=$!
for i in {1..100}; do if [[ -s curve/serve.txt ]];then break;fi; sleep 0.1; done
HALF_SPANS=1 TINT=1 MATRIX=1 CORNERS=1 DIRECT=1 RENDER=1 LAYERS=1 node app/measure.mjs "$(cat curve/serve.txt)" inputs checkpoints/Interactive.tps >stretch/arc-coverage.log 2>&1 || { tail -16 stretch/arc-coverage.log;exit 1; }
wait "$servepid"
tail -7 stretch/arc-coverage.log
