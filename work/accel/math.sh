set -eu
runner="./Open Tabphone.command"
serve_local() {
  : > next/url-"$1"
  TMPDIR="$PWD" "$runner" --serve-test >next/url-"$1" &
  localpid=$!
  for _ in {1..100}; do test -s next/url-"$1" && break; sleep .1; done
  site=$(cat next/url-"$1")
  [[ "$site" == http://127.0.0.1:* ]]
}
serve_local matrix
node app/check-matrix.mjs "$site"
wait $localpid
serve_local blverify
node app/check-blend.mjs "$site"
wait $localpid
node app/check-display.mjs
