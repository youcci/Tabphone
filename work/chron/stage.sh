set -eu
umask 077
cmp Tabphone.html stretch/span.html
cmp README.md chron/prior/README.md
PYTHONPATH=ahead python3 chron/docs.py
grep -q 'All three gestures returned to a live Home surface' chron/report.md
cp chron/report.md README.md
cp stretch/swift.html Tabphone.html
zsh -x chron/ship.sh >chron/dry.log 2>&1 || { tail -12 chron/dry.log|cut -c1-180; exit 1; }
tail -5 chron/dry.log
