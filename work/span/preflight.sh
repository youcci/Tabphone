set -eu
umask 077
cmp span/main.private span/mcut.private
cmp span/full.private span/fcut.private
PYTHONPATH=ahead python3 span/compare.py mcut fcut
for tag in mcutone fcutone fcuttwo mcuttwo;do
 f=lookup/prism-$tag.log
 grep -q 'Median seconds' "$f"
 test "$(grep -c 'live final swap true' "$f")" = 6
 test "$(grep -c 'worker and GPU timing' "$f")" = 6
 grep -q 'deepStrictEqual' "$f"
 if grep -Eq 'Timeout|actual: [0-9]|SyntaxError' "$f";then exit 1;fi
done
