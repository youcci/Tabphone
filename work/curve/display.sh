set -eu
umask 077
for attempt in {1..100}; do
 if grep -q 'Median seconds' curve/trim-first.log 2>/dev/null;then break;fi
 sleep 1
done
node app/check-arm64.mjs stretch/arc.html >curve/arm.log 2>&1 || { tail -14 curve/arm.log;exit 1; }
node app/check-display.mjs >curve/arc-display.log 2>&1 || { tail -14 curve/arc-display.log;exit 1; }
tail -1 curve/arc-display.log
zsh curve/b.sh
