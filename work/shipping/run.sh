set -eu
umask 077
dir=$(mktemp -d "$PWD/shipping/files.XXXXXXXX")
TMPDIR="$dir" "./shipping/Open Tabphone.command" --serve-test >"$dir/url" 2>"$dir/err" &
servepid=$!
for i in {1..120}; do if [[ -s "$dir/url" ]];then break;fi; sleep 0.1; done
node shipping/run.mjs "$(cat "$dir/url")" inputs
wait "$servepid"
