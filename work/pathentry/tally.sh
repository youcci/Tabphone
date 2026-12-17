set -eu
umask 077
WEBGPU=1 REALTIME=1 CYCLES=2 node pathentry/tally.mjs wordcount >pathentry/tally.log 2>&1 || { grep -q 'Median seconds' pathentry/tally.log || { tail -10 pathentry/tally.log|cut -c1-122; exit 1; }; }
python3 pathentry/summary.py
