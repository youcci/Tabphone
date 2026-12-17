set -eu
umask 077
for attempt in {1..100}; do
  if grep -q 'Median seconds for Clock' stretch/pace-control-repeat.log; then break; fi
  sleep 1
done
zsh stretch/regress.sh >sprint/final.log 2>&1 || { tail -22 sprint/final.log;exit 1; }
CARGO_NET_OFFLINE=true node app/check-pixels.mjs >>sprint/final.log 2>&1 || { tail -8 sprint/final.log;exit 1; }
tail -13 sprint/final.log
