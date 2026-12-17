set -eu
umask 077
python3 dispatch/branch.py
zsh chron/build.sh jumps
sed -e 's@counters@jumps@g;s@chron/phase.mjs@dispatch/branch.mjs@g' chron/app.py >dispatch/obbranch.py
python3 dispatch/obbranch.py
