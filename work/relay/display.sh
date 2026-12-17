set -eu
umask 077
for attempt in {1..150}; do
 if grep -q 'Median seconds' relay/arc-first.log 2>/dev/null;then break;fi
 sleep 1
done
node app/check-arm64.mjs stretch/stacklink.html >relay/arm.log 2>&1 || { tail -14 relay/arm.log;exit 1; }
node app/check-display.mjs >relay/stacklink-display.log 2>&1 || { tail -14 relay/stacklink-display.log;exit 1; }
tail -1 relay/stacklink-display.log
zsh relay/b.sh
