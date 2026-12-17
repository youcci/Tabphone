set -eu
umask 077
for attempt in {1..250};do
 if grep -q 'SwapEnd frames' stretch/arc-gate.log 2>/dev/null;then break;fi
 sleep 1
done
zsh curve/parity.sh
node curve/grid.mjs stretch/arc.html >curve/grid.log 2>&1 || { tail -14 curve/grid.log|cut -c1-175;exit 1; }
tail -1 curve/grid.log
