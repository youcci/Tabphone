set -eu
umask 077
CARGO_NET_OFFLINE=true node app/check-pixels.mjs >batchscan/pixels.log 2>&1 || { tail -12 batchscan/pixels.log;exit 1; }
zsh stretch/regress.sh >batchscan/regress.log 2>&1 || { tail -24 batchscan/regress.log|cut -c1-172;exit 1; }
tail -10 batchscan/regress.log
echo pass >batchscan/regress.pass
