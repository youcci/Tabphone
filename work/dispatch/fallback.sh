set -eu
umask 077
for n in {1..205}; do
 if [[ -f lookup/prism-standalone.log ]] && grep -q 'Median seconds' lookup/prism-standalone.log;then break;fi
 sleep 1
done
WEBGPU=1 LAYERS=1 node dispatch/fallback.mjs prism >dispatch/fallback.log 2>&1 || { tail -12 dispatch/fallback.log|cut -c1-144;exit 1; }
tail -5 dispatch/fallback.log
