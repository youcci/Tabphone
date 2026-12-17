set -eu
umask 077
for t in {1..180};do
 if grep -q 'Final merge' smooth/loops-trace2.log 2>/dev/null;then break;fi
 sleep 1
done
zsh smooth/build.sh inner
touch inner/done
zsh stretch/regress.sh >inner/regress.log 2>&1 || { tail -16 inner/regress.log;exit 1; }
CARGO_NET_OFFLINE=true node app/check-pixels.mjs >inner/pixels.log 2>&1 || { tail -12 inner/pixels.log;exit 1; }
tail -2 inner/pixels.log
