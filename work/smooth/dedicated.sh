set -eu
umask 077
for t in {1..95};do
 if grep -q 'Final merge' smooth/fallback.log 2>/dev/null;then break;fi
 sleep 1
done
zsh smooth/diag.sh dedicated-trace dedicated-trace2
