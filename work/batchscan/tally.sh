set -eu
umask 077
for t in {1..300};do
 if grep -q 'SwapEnd frames' lookup/lines-standalone.log 2>/dev/null;then break;fi
 sleep 1
done
grep -q 'SwapEnd frames' lookup/lines-standalone.log
WEBGPU=1 REALTIME=1 CYCLES=2 node batchscan/tally.mjs nrows >batchscan/tally.log 2>&1 || { grep -q 'Median seconds' batchscan/tally.log || { tail -12 batchscan/tally.log|cut -c1-144;exit 1; }; }
python3 batchscan/summary.py
