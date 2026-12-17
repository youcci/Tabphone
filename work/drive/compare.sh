set -eu
umask 077
export WEBGPU=1 REALTIME=1 CYCLES=3
for b in guard-release drive; do
  result=0
  node stretch/qa.mjs "$b" >stretch/"$b"-repeat.log 2>&1 || result=$?
  echo "$b" $result
  grep -E '│ [0-9]|Median seconds|SwapEnd frames|maxGapMs:' stretch/"$b"-repeat.log
done
