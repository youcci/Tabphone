set -eu
umask 077
python3 batchscan/count.py
zsh chron/build.sh nrows
sed -e 's@counters@nrows@g;s@chron/phase.mjs@batchscan/tally.mjs@g' chron/app.py >batchscan/observe.py
python3 batchscan/observe.py
