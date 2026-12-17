set -eu
umask 077
dir=$(mktemp -d "$PWD/validate/files.XXXXXXXX")
TMPDIR="$dir" "./validate/Open Tabphone.command" --serve-test >"$dir/url" 2>"$dir/err" &
servepid=$!
for i in {1..120}; do if [[ -s "$dir/url" ]];then break;fi; sleep 0.1; done
CHECK_SETTINGS=1 CAPTURE=validate/latest.png node app/check-guest-metal.mjs "$(cat "$dir/url")" inputs
wait "$servepid"
