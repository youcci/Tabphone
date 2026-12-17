set -eu
umask 077
export WEBGPU=1 RESAVE=1 CYCLES=1
tag=$1
d=$(mktemp -d "$PWD/span/saved.XXXXXX")
cp "Open Tabphone.command" "$d/"
cp "stretch/$tag.html" "$d/Tabphone.html"
TMPDIR="$d" "$d/Open Tabphone.command" --serve-test >"$d/serve.txt" 2>"$d/serve.err" &
servepid=$!
for i in {1..100}; do if [[ -s "$d/serve.txt" ]];then break;fi; sleep 0.1; done
dest=span/$tag-investigate.log
node span/investigate-run.mjs "$(cat "$d/serve.txt")" inputs checkpoints/Settled.tps >"$dest" 2>&1 || { tail -16 "$dest"|cut -c1-172;exit 1; }
wait "$servepid"
grep -E 'Saved|Restored|New checkpoint|frame candidate' "$dest"
