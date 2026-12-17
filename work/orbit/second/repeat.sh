set -eu
for attempt in {1..220}; do
  if grep -q 'all.log:test result: ok' orbit/second/tests.log 2>/dev/null && grep -q 'Same page TLBI' orbit/second/arms.log 2>/dev/null && [[ $(grep -c 'Same page TLBI' orbit/second/arms.log) -ge 3 ]]; then break; fi
  sleep 1
done
grep -q 'all.log:test result: ok' orbit/second/tests.log
zsh orbit/second/ablatency.sh
python3 orbit/second/study.py
