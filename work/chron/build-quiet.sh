set -eu
umask 077
for t in {1..150};do if grep -q 'SwapEnd frames' lookup/swift-standalone.log 2>/dev/null;then break;fi; sleep 1;done
zsh chron/build.sh lighttrace
node --check chron/timing.mjs
