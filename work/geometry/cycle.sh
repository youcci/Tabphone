set -eu
umask 077
dir=$(mktemp -d "$PWD/geometry/files.XXXXXXXX")
TMPDIR="$dir" "./Open Tabphone.command" --serve-test >"$dir/url" 2>"$dir/err" &
servepid=$!
for i in {1..120}; do if [[ -s "$dir/url" ]];then break;fi; sleep 0.1; done
WEBGPU=1 CYCLES=1 node geometry/cycle.mjs "$(cat "$dir/url")" inputs checkpoints/$1.tps
wait "$servepid"
