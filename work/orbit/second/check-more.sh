set -eu
umask 077
export WEBGPU=1
for attempt in {1..190}; do
  if [[ -f orbit/second/tests.log ]]; then break; fi
  sleep 1
done
test -s stretch/secondsample.html
LAYERS=1 CYCLES=3 node orbit/second/sample.mjs secondsample >orbit/second/sample.log 2>&1 || { tail -7 orbit/second/sample.log;exit 1; }
python3 orbit/second/summary.py > orbit/second/summary.log
cut -c1-143 orbit/second/summary.log
node app/check-arm64.mjs stretch/{steady,thermal,secondway}.html > orbit/second/arms.log 2>&1 || { tail -14 orbit/second/arms.log; exit 1; }
rg 'mixed transfer|Cold integer' orbit/second/arms.log
