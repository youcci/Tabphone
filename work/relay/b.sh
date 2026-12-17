set -eu
umask 077
export WEBGPU=1
for attempt in {1..125};do
 if grep -q 'all.log:test result: ok' relay/regress.log 2>/dev/null;then break;fi
 if grep -q 'FAILED' relay/regress.log 2>/dev/null;then exit 1;fi
 sleep 1
done
for b in arc stacklink; do
 REALTIME=1 CYCLES=3 node relay/qa.mjs "$b" >relay/$b-repeat.log 2>&1 || grep -q 'Median seconds' relay/$b-repeat.log || { tail -14 relay/$b-repeat.log;exit 1; }
 grep -E 'Final corners|Median seconds|SwapEnd frames' relay/$b-repeat.log
done
CYCLES=3 MILESTONE=1 VIS=1 node hinge/screen.mjs stacklink >stretch/stacklink-gate.log 2>&1 || { tail -18 stretch/stacklink-gate.log;exit 1; }
grep -E '│ [012]|Median seconds|SwapEnd frames' stretch/stacklink-gate.log
zsh relay/extra.sh
