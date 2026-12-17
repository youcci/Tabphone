#!/bin/zsh
set -eu
runner="./Open Tabphone.command"
TMPDIR="$PWD" "$runner" --check >next/links-dir
folder=$(cat next/links-dir)
test "$(readlink "$folder/Tabphone.tps")" != ""
cmp "$folder/Tabphone.tps" checkpoints/Settled.tps
serve_local() {
  : > next/url-"$1"
  TMPDIR="$PWD" "$runner" --serve-test >next/url-"$1" &
  localpid=$!
  for _ in {1..100}; do test -s next/url-"$1" && break; sleep .1; done
  site=$(cat next/url-"$1")
  [[ "$site" == http://127.0.0.1:* ]]
}
serve_local check
DIRECT=1 WEBGPU=1 FRAME=1 RESUME="$folder/Tabphone.tps" node app/check-browser.mjs "$site" "$folder"
wait $localpid
node app/check-browser.mjs ./Tabphone.html inputs
serve_local atom
node app/check-atomics.mjs "$site"
wait $localpid
serve_local blend
node app/check-blend.mjs "$site"
wait $localpid
serve_local matrix
node app/check-matrix.mjs "$site"
wait $localpid
node app/check-display.mjs
node app/check-arm64.mjs ./Tabphone.html
serve_local roundtrip
DIRECT=1 WEBGPU=1 MATRIX=1 RENDER=1 node app/measure.mjs "$site" "$folder" checkpoints/Interactive.tps
wait $localpid
