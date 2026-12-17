set -eu
umask 077
export WEBGPU=1 CYCLES=2
node span/timing.mjs discovery >cadence2/walk.log 2>&1 || { tail -16 cadence2/walk.log|cut -c1-144;exit 1; }
grep -q 'Median seconds' cadence2/walk.log
grep '^TRACE ' cadence2/walk.log|tail -1
tail -3 cadence2/walk.log|cut -c1-144
