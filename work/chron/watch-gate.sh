set -eu
umask 077
for t in {1..192};do
 if grep -q 'SwapEnd frames' lookup/swift-standalone.log 2>/dev/null;then break;fi
 sleep 1
done
grep -q 'SwapEnd frames' lookup/swift-standalone.log
WEBGPU=1 REALTIME=1 CYCLES=3 node chron/profile.mjs revision >chron/profile.log 2>&1 || { grep -q 'Median seconds' chron/profile.log || { tail -12 chron/profile.log|cut -c1-144;exit 1; }; }
grep -E 'PHASE|Median seconds' chron/profile.log|cut -c1-146
