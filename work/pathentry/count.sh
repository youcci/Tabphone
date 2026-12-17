set -eu
umask 077
python3 pathentry/count.py
zsh chron/build.sh wordcount
sed -e 's@counters@wordcount@g;s@chron/phase.mjs@pathentry/tally.mjs@g' chron/app.py >pathentry/observe.py
python3 pathentry/observe.py
