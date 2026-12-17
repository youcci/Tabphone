set -eu
umask 077
test -f span/regress.pass
zsh span/preflight.sh >span/preflight.log
for k in first repeat standalone;do
 f=lookup/relay-$k.log
 test "$(grep -c 'live final swap true' "$f")" = 6
 test "$(grep -c 'worker and GPU timing' "$f")" = 6
 grep -q 'AssertionError.*clock took at least 2 seconds' "$f"
 if grep -Eq 'Timeout|actual: [0-9]|SyntaxError' "$f";then exit 1;fi
done
cmp pathentry/report.md README.md
PYTHONPATH=ahead python3 span/short.py
test -s span/report.md
cp span/report.md README.md
chmod 644 README.md
umask 022
zsh span/ship.sh --publish >span/publish.log 2>&1 || { tail -12 span/publish.log |cut -c1-168;exit 1; }
cp span/Tabphone-performance.md ../outputs/Tabphone-performance.md
chmod 644 ../outputs/Tabphone-performance.md
cmp span/report.md README.md
tail -10 span/publish.log
