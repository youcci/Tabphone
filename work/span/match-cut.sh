set -eu
export LUMA=1 COMPOSITE=1
for d in mcutone fcutone fcuttwo mcuttwo; do
  HINTS=${d[1,4]} zsh span/run.sh prism-$d
done
