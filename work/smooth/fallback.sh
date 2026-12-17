set -eu
umask 077
for t in {1..125};do
 if grep -q 'Final merge' smooth/busy.log 2>/dev/null;then break;fi
 sleep 1
done
WEBGPU=1 MILESTONE=1 CYCLES=1 node smooth/fallback.mjs smooth >smooth/fallback.log 2>&1 || { tail -12 smooth/fallback.log|cut -c1-144;exit 1; }
grep -E 'Final merge|candidate|SwapEnd frames' smooth/fallback.log
