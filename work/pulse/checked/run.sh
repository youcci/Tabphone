set -eu
umask 077
dir=$(mktemp -d "$PWD/pulse/checked/files.XXXXXXXX")
TMPDIR="$dir" "./pulse/checked/Open Tabphone.command" --serve-test >"$dir/url" 2>"$dir/err" &
servepid=$!
for i in {1..120}; do if [[ -s "$dir/url" ]];then break;fi; sleep 0.1; done
PROFILE_JIT=1 node pulse/checked/benchmark-metal.mjs "$(cat "$dir/url")" inputs pulse/checked
wait "$servepid"
