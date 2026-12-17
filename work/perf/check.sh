#!/bin/zsh
set -eu
runner="../outputs/Open Tabphone.command"
TMPDIR="$PWD" "$runner" --check >perf/links-dir
folder=$(cat perf/links-dir)
test "$(readlink "$folder/Tabphone.tps")" != ""
cmp "$folder/Tabphone.tps" checkpoints/Interactive.tps
serve_local() {
  TMPDIR="$PWD" "$runner" --serve-test >perf/url-"$1" &
  localpid=$!
  for _ in {1..100}; do test -s perf/url-"$1" && break; sleep .1; done
  site=$(cat perf/url-"$1")
  [[ "$site" == http://127.0.0.1:* ]]
}
serve_local check
FRAME=1 RESUME="$folder/Tabphone.tps" node app/check-browser.mjs "$site" "$folder"
wait $localpid
node app/check-browser.mjs ../outputs/Tabphone.html inputs
serve_local roundtrip
node app/measure.mjs "$site" "$folder" "$folder/Tabphone.tps"
wait $localpid
