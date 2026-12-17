set -eu
umask 077
for attempt in {1..160}; do
  if grep -Eq 'SwapEnd frames|AssertionError|Error:' stretch/secondway-coverage.log 2>/dev/null; then break; fi
  sleep 1
done
zsh orbit/second/probe.sh
python3 orbit/second/wasm.py
zsh stretch/regress.sh >orbit/second/tests.log 2>&1 || { tail -18 orbit/second/tests.log;exit 1; }
tail -8 orbit/second/tests.log
