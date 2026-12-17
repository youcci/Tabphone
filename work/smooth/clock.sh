set -eu
umask 077
for t in {1..150};do
 if grep -q 'Final merge' smooth/dedicated-trace2.log 2>/dev/null;then break;fi
 sleep 1
done
for tag in hz2 hz8 hz1; do
 WEBGPU=1 REALTIME=1 CYCLES=3 node smooth/diag.mjs $tag >smooth/$tag-test.log 2>&1 || grep -q 'Median seconds' smooth/$tag-test.log || { tail -7 smooth/$tag-test.log |cut -c1-105; continue; }
 grep -E 'Final merge|Median seconds|SwapEnd frames' smooth/$tag-test.log
done
