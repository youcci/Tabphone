set -eu
umask 077
node app/check-layout.mjs Tabphone.html >geometry/layout.log 2>&1 || { tail -12 geometry/layout.log|cut -c1-144;exit 1; }
zsh geometry/cycle.sh NativeDisplay >geometry/cycle.log 2>&1 || { tail -10 geometry/cycle.log |cut -c1-145;exit 1; }
grep -E 'Display|frame candidate|SwapEnd frames' geometry/cycle.log |cut -c1-160
zsh geometry/verify-browser.sh NativeDisplay >geometry/recheck.log 2>&1 || { tail -12 geometry/recheck.log |cut -c1-145;exit 1; }
tail -8 geometry/recheck.log
