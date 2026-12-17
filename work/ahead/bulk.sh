set -eu
umask 077
for t in {1..125};do
 if grep -q 'worker handoff in ms' ahead/test-span.log 2>/dev/null;then break;fi
 sleep 1
done
for op in modulate mix; do
 node "ahead/bulk-$op.mjs" stretch/span.html >"ahead/bulk-$op.log" 2>&1 || { tail -12 "ahead/bulk-$op.log" |cut -c1-144;exit 1; }
 head -1 "ahead/bulk-$op.log"|cut -c1-96
done
