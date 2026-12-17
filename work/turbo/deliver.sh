#!/bin/zsh
set -eu
zsh turbo/preflight.sh
cmp app/worker.mjs turbo/prior/worker.mjs
cp perf/jitrelease-backhome.png ../outputs/Tabphone-Home.png
chmod 600 ../outputs/Tabphone-Home.png
zsh deliver.sh
zsh turbo/verify.sh
folder=$(TMPDIR="$PWD" "../outputs/Open Tabphone.command" --check)
cmp "$folder/Tabphone.tps" checkpoints/Interactive.tps
for f in Image rootfs.img data.img; do test -r "$folder/$f"; done
echo "Packaged launcher checks passed"
