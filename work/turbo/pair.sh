set -eu
umask 077
for build in base fast fast base base fast; do
  dir=$(mktemp -d "$PWD/turbo/$build/pair.XXXXXXXX")
  TMPDIR="$dir" "./turbo/$build/Open Tabphone.command" --serve-test >"$dir/url" 2>"$dir/err" &
  servepid=$!
  for i in {1..120}; do if [[ -s "$dir/url" ]];then break;fi; sleep 0.1; done
  echo "$build"
  METAL_BOOT=1 node turbo/launch-timed.mjs "$(cat "$dir/url")" inputs >"$dir/out" 2>&1 || { tail -5 "$dir/out"; exit 1; }
  wait "$servepid"
  grep -E '^seconds|Virtual Metal system|Guest readback verified' "$dir/out"
done
