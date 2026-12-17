set -eu
umask 077
dir=$(mktemp -d "$PWD/geometry/files.XXXXXXXX")
TMPDIR="$dir" "./Open Tabphone.command" --serve-test >"$dir/url" 2>"$dir/err" &
servepid=$!
for i in {1..120}; do if [[ -s "$dir/url" ]];then break;fi; sleep 0.1; done
WEBGPU=1 FRAME=1 RESUME="$PWD/checkpoints/$1.tps" node app/check-browser.mjs "$(cat "$dir/url")" inputs
wait "$servepid"
