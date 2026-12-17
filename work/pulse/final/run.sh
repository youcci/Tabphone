set -eu
umask 077
dir=$(mktemp -d "$PWD/pulse/final/files.XXXXXXXX")
TMPDIR="$dir" "./pulse/final/Open Tabphone.command" --serve-test >"$dir/url" 2>"$dir/err" &
servepid=$!
for i in {1..120}; do if [[ -s "$dir/url" ]];then break;fi; sleep 0.1; done
PROFILE_JIT=1 node pulse/final/benchmark-metal.mjs "$(cat "$dir/url")" inputs pulse/final
wait "$servepid"
