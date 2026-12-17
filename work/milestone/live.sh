#!/bin/zsh
set -eu
umask 077
for name in "$@"; do
 [[ "$name" =~ ^[a-z0-9-]+$ ]]
 echo "Starting $name"
 log="milestone/$name.log"
 node milestone/measure.mjs "$name" >"$log" 2>&1 || { tail -12 "$log"; exit 1; }
 grep -E 'candidate|delivery|SwapEnd frames' "$log" |tail -3
done
