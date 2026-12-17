set -eu
umask 077
for t in {1..250};do
 if [[ -s stretch/loops.html ]] && grep -q 'Final merge' smooth/hz1-test.log 2>/dev/null;then break;fi
 sleep 1
done
node smooth/nested-browser.mjs stretch/{smooth,loops,loops,smooth,smooth,loops}.html >smooth/loop-bench.log 2>&1 || { tail -16 smooth/loop-bench.log|cut -c1-144;exit 1; }
cat smooth/loop-bench.log
node app/check-arm64.mjs stretch/loops.html >smooth/loop-arm.log 2>&1 || { tail -18 smooth/loop-arm.log|cut -c1-144;exit 1; }
zsh smooth/diag.sh loops-trace loops-trace2
