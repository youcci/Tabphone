set -eu
umask 077
for t in {1..125}; do if grep -q '^prism-mcuttwo$' span/match.log; then break; fi; sleep 1; done
grep -q '^prism-mcuttwo$' span/match.log
zsh span/preflight.sh >span/preflight.log 2>&1 || { tail -16 span/preflight.log;exit 1; }
zsh span/promote.sh >span/promote.log 2>&1 || { tail -16 span/promote.log;exit 1; }
zsh span/regress.sh
