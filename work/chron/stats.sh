set -eu
umask 077
python3 chron/stats.py
zsh chron/build.sh counters
sed -e 's@relay/trace@app_replace@g;s@app_replace@smooth/lab@g;s@lookupstats@counters@g;s@lookup/phase.mjs@chron/phase.mjs@g' lookup/app.py >chron/app.py
python3 chron/app.py
