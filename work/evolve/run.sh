set -eu
umask 077
dir=$(mktemp -d "$PWD/vgpu/files.XXXXXXXX")
TMPDIR="$dir" "./evolve/Open Tabphone.command" --serve-test >"$dir/url" 2>"$dir/err" &
servepid=$!
for i in {1..120}; do if [[ -s "$dir/url" ]];then break;fi; sleep 0.1; done
METAL_BOOT=1 OBSERVE=${2:-108} LONG_BOOT=1 OUT="evolve/$1" node evolve/observe.mjs "$(cat "$dir/url")" inputs
wait "$servepid"
