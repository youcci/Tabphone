set -eu
umask 077
export WEBGPU=1
node app/check-cadence.mjs >sprint/rate.log
for b in pace-control; do
  result=0
  REALTIME=1 CYCLES=3 node stretch/qa.mjs "$b" >stretch/"$b"-repeat.log 2>&1 || result=$?
  echo "$b" $result
  grep -E '│ [0-9]|Median seconds|SwapEnd frames|maxGapMs:' stretch/"$b"-repeat.log
done
node app/check-cadence.mjs >>sprint/rate.log
CYCLES=1 node rhythm/settled.mjs swift >sprint/ready.log 2>&1 || { tail -12 sprint/ready.log;exit 1; }
