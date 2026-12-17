#!/bin/zsh
set -eu
folder=$(cat next/links-dir)
: > graphics/url
TMPDIR="$PWD" "./Open Tabphone.command" --serve-test >graphics/url &
localpid=$!
for _ in {1..100}; do test -s graphics/url && break; sleep .1; done
site=$(cat graphics/url)
DIRECT=1 WEBGPU=1 node app/measure.mjs "$site" "$folder" "$folder/Tabphone.tps"
wait $localpid
