set -eu
umask 077
python3 dispatch/scan.py
zsh chron/build.sh msgct
sed -e 's@counters@msgct@g;s@chron/phase.mjs@dispatch/tally.mjs@g' chron/app.py >dispatch/observe.py
python3 dispatch/observe.py
