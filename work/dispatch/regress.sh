set -eu
umask 077
CARGO_NET_OFFLINE=true node app/check-pixels.mjs >dispatch/pixels.log 2>&1 || { tail -12 dispatch/pixels.log;exit 1; }
zsh stretch/regress.sh >dispatch/regress.log 2>&1 || { tail -24 dispatch/regress.log|cut -c1-172;exit 1; }
tail -10 dispatch/regress.log
echo pass >dispatch/regress.pass
