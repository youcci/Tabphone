set -eu
umask 077
python3 chron/stride.py
zsh chron/build.sh stride
sed -e 's@counters@stride@g;s@chron/phase.mjs@chron/stride.mjs@g' chron/app.py >chron/strideapp.py
python3 chron/strideapp.py
