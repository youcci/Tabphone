set -eu
umask 077
export WEBGPU=1
for attempt in {1..125};do
 if grep -q 'all.log:test result: ok' curve/regress.log 2>/dev/null;then break;fi
 if grep -q 'FAILED' curve/regress.log 2>/dev/null;then exit 1;fi
 sleep 1
done
for b in trim arc; do
 REALTIME=1 CYCLES=3 node curve/qa.mjs "$b" >curve/$b-repeat.log 2>&1 || grep -q 'Median seconds' curve/$b-repeat.log || { tail -14 curve/$b-repeat.log;exit 1; }
 grep -E 'Final corners|Median seconds|SwapEnd frames' curve/$b-repeat.log
done
CYCLES=3 MILESTONE=1 VIS=1 node hinge/screen.mjs arc >stretch/arc-gate.log 2>&1 || { tail -18 stretch/arc-gate.log;exit 1; }
grep -E '│ [012]|Median seconds|SwapEnd frames' stretch/arc-gate.log
zsh curve/extra.sh
