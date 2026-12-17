set -eu
umask 077
for t in {1..95};do
 if grep -q 'Final merge' smooth/smooth-trace2.log 2>/dev/null;then break;fi
 sleep 1
done
WEBGPU=1 REALTIME=1 CYCLES=2 node smooth/busy.mjs smooth >smooth/busy.log 2>&1 || grep -q 'Final merge' smooth/busy.log || { tail -12 smooth/busy.log|cut -c1-144;exit 1; }
python3 smooth/gaps.py busy
