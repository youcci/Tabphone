set -eu
umask 077
for t in {1..100}; do if grep -q '^prism-mcuttwo$' span/match.log; then break; fi; sleep 1; done
grep -q '^prism-mcuttwo$' span/match.log
zsh span/retrace.sh >span/retrace.log 2>&1 || { tail -13 span/retrace.log|cut -c1-144;exit 1; }
python3 span/account.py count-fcut count-mcut >span/patterns.txt
test -f span/regress.pass
zsh span/restore.sh relay >span/resave.log 2>&1 || { tail -17 span/resave.log|cut -c1-144;exit 1; }
zsh span/qa.sh >span/qa.log 2>&1 || { tail -17 span/qa.log|cut -c1-144;exit 1; }
tail -10 span/qa.log
