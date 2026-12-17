set -eu
umask 077
for i in {1..108};do
 if grep -q 'Median seconds' relay/named.log 2>/dev/null;then break;fi
 if grep -q 'Error:' relay/named.log 2>/dev/null;then break;fi
 sleep 1
done
export WEBGPU=1 REALTIME=1 CYCLES=3
for b in stacklink selective;do
 file=stretch/stacklink.html
 if [[ "$b" == selective ]];then file=stretch/relayselective.html;fi
 d="$PWD/relay/phase-$b"
 mkdir -p "$d"
 cp "Open Tabphone.command" "$d/"
 cp "$file" "$d/Tabphone.html"
 TMPDIR="$d" "$d/Open Tabphone.command" --serve-test >"$d/serve.txt" 2>"$d/serve.err" &
 servepid=$!
 for i in {1..100}; do if [[ -s "$d/serve.txt" ]];then break;fi; sleep 0.1; done
 dest=relay/$b-post.log
 node app/measure.mjs "$(cat "$d/serve.txt")" inputs checkpoints/Settled.tps >"$dest" 2>&1 || grep -q 'Median seconds' "$dest" || { tail -12 "$dest"|cut -c1-142;exit 1; }
 wait "$servepid"
 grep -E '│ [012]|Median seconds|SwapEnd frames' "$dest"
 test "$(grep -c 'worker and GPU timing' "$dest")" = 6 || exit 1
done
