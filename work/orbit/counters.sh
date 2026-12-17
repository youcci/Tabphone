set -eu
umask 077
for attempt in {1..100}; do
  if grep -Eq 'SwapEnd frames|AssertionError|Error:' stretch/thermal-coverage.log 2>/dev/null; then break; fi
  sleep 1
done
WEBGPU=1 LAYERS=1 CYCLES=3 node orbit/sample.mjs orbitsample >orbit/measured.log 2>&1 || { tail -7 orbit/measured.log;exit 1; }
sed 's@orbit/sample.log@orbit/measured.log@' orbit/summary.py > orbit/measured.py
python3 orbit/measured.py > orbit/summary.log
tail -4 orbit/summary.log
