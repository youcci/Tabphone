#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
# Build jit-emitter.wasm and the test harness of the engine it belongs to
# (tmp/harness-v26-emitter, for test-v26-emitter.mjs).
#   bash build-jit-emitter.sh [engine scripts, in order; default kw-v25-opt.py]
# KW_VENDOR: the vendor checkout, where it is not ./vendor (a git worktree).
# An engine only accepts the emitter built from its own tree, so a shipped
# engine takes jit-emitter.wasm from its own build: run kw-v26-emitter.py
# after the last engine script, and lower bin/jit-emitter.wasm as done here.
set -euo pipefail
cd "$(dirname "$0")"
scripts=("${@:-kw-v25-opt.py}")
vendor="${KW_VENDOR:-vendor}"
rev=865724bf6140b5d5edeb31db6306db4a5afd8d74
test "$(git -C "$vendor" rev-parse HEAD)" = "$rev"

container=$(docker run -d --rm --cpus=4 --memory=6g -w /build tabphone-kw-dev:local sleep infinity)
trap 'docker stop -t 2 "$container" >/dev/null || true' EXIT
git -C "$vendor" archive "$rev" | docker exec -i "$container" tar xf -
COPYFILE_DISABLE=1 tar --no-xattrs -cf - kw-* jit-emitter.zig | docker exec -i "$container" tar xf -
docker exec -i "$container" bash -euo pipefail -s "${scripts[@]}" <<'BUILD'
export PATH=/build/vendor/toolchain/zig:/build/vendor/toolchain/node/bin:$PATH
for script in "$@" kw-v26-emitter.py; do python3 "$script" /engine; done
cd /engine
zig build -j4 -Dkwemu-jit=true -Dkwemu-jit-threshold=262144 -Dkwemu-atomics=true -Dkwemu-stats=false --prefix /out
# As kernel/build.sh lowers the kernel, for browsers without memory64.
lower() {
  /build/vendor/toolchain/binaryen/bin/wasm-opt --enable-memory64 --enable-bulk-memory --enable-sign-ext \
    --enable-nontrapping-float-to-int --enable-mutable-globals --enable-threads --enable-simd \
    --memory64-lowering --table64-lowering -O2 "$1" -o "$2"
}
mkdir /harness
lower /out/bin/jit-emitter.wasm /harness/jit-emitter.wasm
lower /out/bin/kwemu-harness-jit.wasm /harness/jit32.wasm
cp /out/bin/kwemu-harness-jit.wasm /harness/jit.wasm
cp /out/guest/a64/*.elf /harness/
BUILD
mkdir -p tmp/harness-v26-emitter
docker cp "$container:/harness/." tmp/harness-v26-emitter/ >/dev/null
mv tmp/harness-v26-emitter/jit-emitter.wasm jit-emitter.wasm
ls -l jit-emitter.wasm
