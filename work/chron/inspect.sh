set -eu
umask 077
for t in {1..125};do if grep -q 'Median seconds' chron/profile.log;then break;fi; sleep 1;done
test -s stretch/lighttrace.html
WEBGPU=1 REALTIME=1 CYCLES=3 node chron/timing.mjs lighttrace >chron/lighttrace.log 2>&1 || { grep -q 'Median seconds' chron/lighttrace.log || { tail -12 chron/lighttrace.log |cut -c1-144;exit 1; }; }
python3 chron/event.py chron/lighttrace.log >chron/moments.txt
cat chron/moments.txt |grep -E 'UIApplication|tap|motion|Moved|Ended'|tail -11|cut -c1-144
