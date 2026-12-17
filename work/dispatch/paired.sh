set -eu
umask 077
for n in {1..165};do
 if [[ -f dispatch/fallback.log ]] && grep -q 'Final merge' dispatch/fallback.log;then break;fi
 sleep 1
done
export COMPOSITE=1
zsh lookup/run.sh lines-pairone
LUMA=1 zsh lookup/run.sh prism-pairone prism-pairtwo
zsh lookup/run.sh lines-pairtwo
