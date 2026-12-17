set -eu
umask 077
WEBGPU=1 MILESTONE=1 CYCLES=3 node span/timing.mjs edgekind >span/kinds.log 2>&1 || { tail -13 span/kinds.log |cut -c1-144;exit 1; }
python3 span/whysum.py >span/kinds.txt
grep -E 'event|SpringBoard' span/kinds.txt
LUMA=1 COMPOSITE=1 zsh lookup/run.sh aftercall-first aftercall-repeat
