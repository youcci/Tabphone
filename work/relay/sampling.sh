set -eu
umask 077
for i in {1..215}; do
 if grep -q 'SwapEnd frames' stretch/stacklink-coverage.log 2>/dev/null; then break;fi
 sleep 1
done
WEBGPU=1 LAYERS=1 CYCLES=3 node relay/stats.mjs relaystats >relay/study.log 2>&1 || { tail -14 relay/study.log|cut -c1-150;exit 1; }
python3 relay/analysis.py
