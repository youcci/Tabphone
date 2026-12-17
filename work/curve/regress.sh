set -eu
umask 077
for attempt in {1..145}; do
 if grep -q 'Median seconds' curve/trim-first.log 2>/dev/null;then break;fi
 sleep 1
done
zsh curve/parity.sh >curve/verified.log 2>&1 || { tail -14 curve/verified.log; exit 1; }
tail -1 curve/verified.log
zsh stretch/regress.sh >curve/regress.log 2>&1 || { tail -18 curve/regress.log; exit 1; }
tail -6 curve/regress.log
