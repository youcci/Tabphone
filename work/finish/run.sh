set -eu
umask 077
dir=$(mktemp -d "$PWD/finish/files.XXXXXXXX")
TMPDIR="$dir" "./finish/Open Tabphone.command" --serve-test >"$dir/url" 2>"$dir/err" &
servepid=$!
for i in {1..120}; do if [[ -s "$dir/url" ]];then break;fi; sleep 0.1; done
CHECK_HOME=1 CAPTURE=finish/latest.png node app/check-guest-metal.mjs "$(cat "$dir/url")" inputs
wait "$servepid"
