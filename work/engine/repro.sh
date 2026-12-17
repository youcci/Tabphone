set -eu
umask 077
for name in "$@"; do
  v="hot-$name"
  cp "perf/$name.html" "perf/$v.html"
  CHK=checkpoints/jit-settled.tps VIS=1 node accel/resume.mjs "$v" >"milestone/$v.log" 2>&1 || { tail -9 "milestone/$v.log";exit 1; }
  python3 milestone/summary_motion.py "$v"
  grep 'matrices:' "milestone/$v.log" || true
done
