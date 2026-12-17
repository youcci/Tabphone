set -eu
umask 077
export WEBGPU=1 REALTIME=1 CYCLES=3
for b in stacklink arc; do
  node relay/qa.mjs "$b" >relay/$b-first.log 2>&1 || grep -q 'Median seconds' relay/$b-first.log || { tail -14 relay/$b-first.log; exit 1; }
  grep -E 'Final corners|Median seconds|SwapEnd frames' relay/$b-first.log
done
