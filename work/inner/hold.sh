set -eu
umask 077
for t in {1..260};do
 if grep -q 'SwapEnd frames' lookup/inner-repeat.log 2>/dev/null;then break;fi
 sleep 1
done
for tag in inner stacklink;do
 d="$PWD/inner/hold-$tag"
 mkdir -p "$d"
 cp "Open Tabphone.command" "$d/"
 cp "stretch/$tag.html" "$d/Tabphone.html"
 TMPDIR="$d" "$d/Open Tabphone.command" --serve-test >"$d/serve.txt" 2>"$d/serve.err" &
 servepid=$!
 for i in {1..100}; do if [[ -s "$d/serve.txt" ]];then break;fi; sleep 0.1; done
 dest=inner/hold-$tag.log
 TAG="$tag" WEBGPU=1 DRAG=1 TRACK_DRAG=1 node inner/hold.mjs "$(cat "$d/serve.txt")" inputs checkpoints/Settled.tps >"$dest" 2>&1 || { tail -12 "$dest"|cut -c1-144;exit 1; }
 wait "$servepid"
 tail -2 "$dest"|cut -c1-300
done
