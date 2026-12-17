set -eu
export LUMA=1 COMPOSITE=1
for d in mainone fullone fulltwo maintwo; do
  HINTS=${d[1,4]} zsh span/run.sh prism-$d
done
