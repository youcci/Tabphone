set -eu
umask 077
dir=$(mktemp -d "$PWD/vgpu/files.XXXXXXXX")
TMPDIR="$dir" "./vgpu/research/Open Tabphone.command" --serve-test >"$dir/url" 2>"$dir/err" &
servepid=$!
for i in {1..120}; do if [[ -s "$dir/url" ]];then break;fi; sleep 0.1; done
METAL_BOOT=1 OBSERVE=36 CAPTURE=vgpu/coldframe10.png node vgpu/research/check.mjs "$(cat "$dir/url")" inputs
wait "$servepid"
