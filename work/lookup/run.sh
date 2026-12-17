set -eu
umask 077
export WEBGPU=1 REALTIME=1 CYCLES=3
for arg in "$@"; do
 b=${arg%-*}
 d="$PWD/lookup/run-$arg"
 mkdir -p "$d"
 cp "Open Tabphone.command" "$d/"
 cp "stretch/$b.html" "$d/Tabphone.html"
 TMPDIR="$d" "$d/Open Tabphone.command" --serve-test >"$d/serve.txt" 2>"$d/serve.err" &
 servepid=$!
 for i in {1..100}; do if [[ -s "$d/serve.txt" ]];then break;fi; sleep 0.1; done
 dest=lookup/$arg.log
 node app/measure.mjs "$(cat "$d/serve.txt")" inputs checkpoints/Settled.tps >"$dest" 2>&1 || grep -q 'Median seconds' "$dest" || { tail -12 "$dest"|cut -c1-142;exit 1; }
 wait "$servepid"
 echo "$arg"
 grep -E 'Median seconds|SwapEnd frames' "$dest"
 test "$(grep -c 'worker and GPU timing' "$dest")" = 6 || exit 1
done
