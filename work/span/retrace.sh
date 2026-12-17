set -eu
umask 077
export WEBGPU=1 MILESTONE=1 CYCLES=3
for tag in fcut mcut;do
 f=span/count-$tag.log
 HINTS=$tag node span/retrace.mjs spanprobe >$f 2>&1 || { tail -14 "$f"|cut -c1-144;grep -q 'Median seconds' "$f" || exit 1; }
 python3 span/groups.py count-$tag >span/count-$tag.txt
 grep -E 'springboard|event ' span/count-$tag.txt|cut -c1-156
done
