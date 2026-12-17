set -eu
umask 077
for attempt in {1..145}; do
 if grep -q 'Median seconds' relay/arc-first.log 2>/dev/null;then break;fi
 sleep 1
done
zsh stretch/regress.sh >relay/regress.log 2>&1 || { tail -14 relay/regress.log|cut -c1-144;exit 1; }
tail -6 relay/regress.log
