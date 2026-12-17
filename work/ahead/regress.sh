set -eu
umask 077
for t in {1..225};do
 if grep -q 'SwapEnd frames' lookup/span-repeat.log 2>/dev/null;then break;fi
 sleep 1
done
zsh stretch/regress.sh >ahead/regress.log 2>&1 || { tail -14 ahead/regress.log;exit 1; }
tail -5 ahead/regress.log
zsh ahead/buildboth.sh >ahead/rebuilt.log 2>&1 || { tail -12 ahead/rebuilt.log;exit 1; }
cmp ahead/tested.html stretch/span.html
echo "Rebuild including tests produced identical binaries"
