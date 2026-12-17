set -eu
umask 077
for attempt in {1..130}; do
  if grep -Eq 'SwapEnd frames|TimeoutError' pathopt/secondway-first.log 2>/dev/null;then break;fi
  sleep 1
done
zsh pathopt/trimprobe.sh
zsh stretch/regress.sh >pathopt/trim-test.log 2>&1 || { tail -18 pathopt/trim-test.log |cut -c1-168;exit 1; }
tail -8 pathopt/trim-test.log
