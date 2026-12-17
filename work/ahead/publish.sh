set -eu
umask 077
cmp README.md ahead/report.md
cmp Tabphone.html ahead/tested.html
grep -q 'SwapEnd frames' lookup/span-standalone.log
python3 ahead/gestures.py >/dev/null
python3 ahead/docs.py
grep -q 'A second three-cycle session ran on its own.' ahead/report.md
cp ahead/report.md README.md
zsh ahead/ship.sh --publish >ahead/publish.log 2>&1 || { tail -23 ahead/publish.log |cut -c1-144;exit 1; }
git -C Vetro diff --check
cmp ../outputs/Tabphone.html ahead/tested.html
cmp release/Tabphone/README.md README.md
tail -10 ahead/publish.log
