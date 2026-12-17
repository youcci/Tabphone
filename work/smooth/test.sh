set -eu
for t in {1..240};do
 if grep -q 'SwapEnd frames' lookup/smooth-repeat.log 2>/dev/null;then break;fi
 sleep 1
done
zsh stretch/regress.sh >smooth/regress.log 2>&1 || {tail -15 smooth/regress.log;exit 1;}
CARGO_NET_OFFLINE=true node app/check-pixels.mjs >smooth/pixels.log 2>&1 || {tail -17 smooth/pixels.log;exit 1;}
tail -2 smooth/pixels.log
