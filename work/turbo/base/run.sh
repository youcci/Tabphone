set -eu
umask 077
dir=$(mktemp -d "$PWD/turbo/base/files.XXXXXXXX")
TMPDIR="$dir" "./turbo/base/Open Tabphone.command" --serve-test >"$dir/url" 2>"$dir/err" &
servepid=$!
for i in {1..120}; do if [[ -s "$dir/url" ]];then break;fi; sleep 0.1; done
node turbo/base/run.mjs "$(cat "$dir/url")" inputs
wait "$servepid"
