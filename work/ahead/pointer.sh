set -eu
umask 077
for t in {1..215};do
 if grep -q 'SwapEnd frames' lookup/span-repeat.log 2>/dev/null;then break;fi
 sleep 1
done
export DRAG_HOME=1 COMPOSITE=1
zsh lookup/run.sh span-pointer
