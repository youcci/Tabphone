set -eu
umask 077
cmp Tabphone.html stretch/swift.html
cmp README.md chron/report.md
PYTHONPATH=ahead python3 batchscan/docs.py
grep -q 'All three gestures returned to a live Home surface' batchscan/report.md
grep -q 'A separate two-cycle diagnostic counted' batchscan/report.md
grep -q 'With grouped fixed-point sampling' batchscan/report.md
grep -q 'The current release passed 428 Rust library and system tests, 54 native JIT tests and 34 JavaScript tests' batchscan/report.md
grep -q 'sampling_preserves' batchscan/report.md
cp batchscan/report.md README.md
cp stretch/lines.html Tabphone.html
zsh -x batchscan/ship.sh >batchscan/dry.log 2>&1 || { tail -12 batchscan/dry.log|cut -c1-180; exit 1; }
tail -5 batchscan/dry.log
