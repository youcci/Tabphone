set -eu
umask 077
node app/check-arm64.mjs perf/ac-candidate.html perf/jit-fast.html >engine/loops-final.log 2>&1 || { tail -12 engine/loops-final.log;exit 1; }
grep 'invalidation\|FP16' engine/loops-final.log
for name in "$@"; do
  VIS=1 node milestone/pixels.mjs "$name" >"milestone/$name.log" 2>&1 || { tail -9 "milestone/$name.log";exit 1; }
  python3 milestone/summary_motion.py "$name"
  grep 'matrices:' "milestone/$name.log"
done
