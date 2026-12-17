set -eu
umask 077
for t in {1..230};do
 if [[ -s smooth/grid.log ]];then break;fi
 sleep 1
done
for t in {1..40};do
 if [[ ! -f smooth/micro.log || $(wc -l <smooth/micro.log) -ge 36 ]]; then break;fi
 sleep 1
done
for tag in "$@"; do
 WEBGPU=1 REALTIME=1 CYCLES=3 node smooth/diag.mjs "${tag%-*}" >smooth/$tag.log 2>&1 || grep -q 'Median seconds' smooth/$tag.log || { tail -13 smooth/$tag.log|cut -c1-150;exit 1; }
 grep -E 'Final merge|Median seconds|SwapEnd frames' smooth/$tag.log
done
