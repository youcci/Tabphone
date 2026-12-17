set -eu
umask 077
for tick in {1..120}; do if [[ -s cadence2/promote.log ]] && grep -q "threads" cadence2/promote.log; then break;fi;sleep 1;done
test -s stretch/folio.html
cmp Tabphone.html stretch/folio.html
zsh cadence2/qa.sh >cadence2/qa.log 2>&1 || { tail -14 cadence2/qa.log|cut -c1-144;exit 1; }
zsh cadence2/restore.sh folio >cadence2/resave.log 2>&1 || { tail -14 cadence2/resave.log|cut -c1-144;exit 1; }
tail -8 cadence2/qa.log
tail -3 cadence2/resave.log
