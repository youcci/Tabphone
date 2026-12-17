set -eu
umask 077
export WEBGPU=1 REALTIME=1 CYCLES=3
for b in arc trim; do
  node curve/qa.mjs "$b" >curve/$b-first.log 2>&1 || grep -q 'Median seconds' curve/$b-first.log || { tail -14 curve/$b-first.log; exit 1; }
  grep -E 'Final corners|Median seconds|SwapEnd frames' curve/$b-first.log
done
