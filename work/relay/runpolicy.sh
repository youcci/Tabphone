set -eu
umask 077
export WEBGPU=1 REALTIME=1 CYCLES=3
for b in early small selective;do
 node relay/qa.mjs "relay$b" >relay/$b-first.log 2>&1 || grep -q 'Median seconds' relay/$b-first.log || { tail -12 relay/$b-first.log|cut -c1-144;exit 1; }
 grep -E '│ [012]|Median seconds|SwapEnd frames' relay/$b-first.log
done
