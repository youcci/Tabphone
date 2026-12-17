set -eu
umask 077
dir=$(mktemp -d "$PWD/turbo/repeat/files.XXXXXXXX")
TMPDIR="$dir" "./turbo/repeat/Open Tabphone.command" --serve-test >"$dir/url" 2>"$dir/err" &
servepid=$!
for i in {1..120}; do if [[ -s "$dir/url" ]];then break;fi; sleep 0.1; done
node app/benchmark-metal.mjs "$(cat "$dir/url")" inputs turbo/repeat
wait "$servepid"
