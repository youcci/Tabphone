set -eu
umask 077
for i in {1..185};do
 if grep -q 'Median seconds' lookup/stacklink-first.log 2>/dev/null;then break;fi
 sleep 1
done
zsh lookup/native.sh || exit 1
zsh stretch/regress.sh >lookup/regress.log 2>&1 || { tail -16 lookup/regress.log|cut -c1-144;exit 1; }
tail -5 lookup/regress.log
