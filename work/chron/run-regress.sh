set -eu
umask 077
for t in {1..120}; do
 if grep -q 'SwapEnd frames' lookup/swift-repeat.log;then break;fi
 sleep 1
done
CARGO_NET_OFFLINE=true node app/check-pixels.mjs >chron/pixels.log 2>&1 || { tail -12 chron/pixels.log;exit 1; }
zsh stretch/regress.sh >chron/regress.log 2>&1 || { tail -24 chron/regress.log|cut -c1-172;exit 1; }
tail -10 chron/regress.log
echo pass >chron/regress.pass
