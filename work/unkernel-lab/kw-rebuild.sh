#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
# Build the SMP kernels from an isolated Linux ARM64 copy. The unkernel
# Git checkout, phone images and host compiler installation stay untouched.
set -euo pipefail
cd "$(dirname "$0")"
rev=865724bf6140b5d5edeb31db6306db4a5afd8d74
test "$(git -C vendor rev-parse HEAD)" = "$rev"
base_image="${KW_BASE_IMAGE:-ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd}"
if test "${KW_DEV_IMAGE:-0}" = 1; then base_image=tabphone-kw-dev:local; fi
container=$(docker run -d --rm --cpus=5 --memory=10g --pids-limit=1024 -w /build \
  "$base_image" sleep infinity)
cleanup_kw_build() { docker stop -t 2 "$container" >/dev/null || true; }
trap cleanup_kw_build EXIT
git -C vendor archive "$rev" | docker exec -i "$container" tar xf -
for source in kw-toolchain.sh kw-wide.py kw-wide-test.zig kw-linear.py kw-linear-test.zig kw-layout.sh kw-retain.py kw-retain-test.zig kw-moves.py kw-moves-test.zig kw-history.py kw-history-test.zig kw-pairs.py kw-runs.py kw-runs-test.zig kw-span.py kw-span-test.zig kw-span.inc kw-slide.py kw-slide.inc kw-slide-test.zig kw-broadcast.py kw-broadcast.inc kw-broadcast-test.zig kw-xlate.py kw-xlate.inc kw-xlate-test.zig kw-pages.S kw-pages.sh kw-window.sh kw-window.S kw-stack.S; do docker cp "$source" "$container:/build/$source"; done
variants='base linear wide'
if test "${KW_HEAT:-0}" = 1; then
  for file in kw-heat.py kw-heat.inc kw-heat-test.zig;do docker cp "$file" "$container:/build/$file";done
fi
docker cp kw-devices.sh "$container:/build/kw-devices.sh"
if test "${KW_DIAGNOSTICS:-0}" = 1; then variants='base stats linear wide'; fi
if test "${KW_BROADCAST:-0}" = 1; then
  variants="$variants broadcast"
  if test "${KW_DIAGNOSTICS:-0}" = 1; then variants="$variants bstats"; fi
fi
if test "${KW_XLATE:-0}" = 1; then
  variants="$variants xlate"
  if test "${KW_DIAGNOSTICS:-0}" = 1; then variants="$variants xstats"; fi
fi
if test "${KW_SLIDE:-0}" = 1; then
  variants="$variants slide"
  if test "${KW_DIAGNOSTICS:-0}" = 1; then variants="$variants slidestats"; fi
fi
if test "${KW_SPAN:-0}" = 1; then variants="$variants span"; fi
if test "${KW_RUNS:-0}" = 1; then variants="$variants runs"; fi
if test "${KW_PAIRS:-0}" = 1; then variants="$variants pairs"; fi
if test "${KW_RING:-0}" = 1; then variants="$variants ring"; fi
if test "${KW_RETAIN:-0}" = 1; then variants="$variants retain"; fi
if test "${KW_HISTORY:-0}" = 1; then variants="$variants history"; fi
if test "${KW_MOVES:-0}" = 1; then variants="$variants moves"; fi
if test "${KW_LAYOUT:-0}" = 1; then variants="base compact split ${variants#base }"; fi
if test "${KW_DEVICES:-0}" = 1; then variants="$variants devices"; fi
if test "${KW_GUARD:-0}" = 1; then
  KW_SPARE=1
  for file in kw-guard.py kw-guard-test.zig;do docker cp "$file" "$container:/build/$file";done
fi
if test "${KW_SPARE:-0}" = 1; then
  KW_REMAP=1
  for file in kw-spare.py kw-spare-test.zig;do docker cp "$file" "$container:/build/$file";done
fi
if test "${KW_REMAP:-0}" = 1; then
  KW_FOLD=1
  for file in kw-remap.py kw-remap-test.zig kw-conflict.S kw-dispatch.S kw-dispatch.sh;do docker cp "$file" "$container:/build/$file";done
fi
if test "${KW_REASONS:-0}" = 1; then
  KW_SCHED=1
  for file in kw-reasons.py kw-reasons-test.zig;do docker cp "$file" "$container:/build/$file";done
fi
if test "${KW_SLIM:-0}" = 1; then KW_COHERE=1; fi
if test "${KW_V3:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v3isa'
fi
if test "${KW_V4:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v4'
fi
if test "${KW_V5:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v5'
fi
if test "${KW_V6:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v6'
fi
if test "${KW_V7:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v7'
fi
if test "${KW_V8:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v8'
fi
if test "${KW_V9:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v9'
fi
if test "${KW_V10:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py kw-v10-opt.py kw-v10-opt-test.zig kw-v10-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v10'
fi
if test "${KW_V11:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py kw-v10-opt.py kw-v10-opt-test.zig kw-v10-linux.py kw-v11-opt.py kw-v11-opt-test.zig kw-v11-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v11'
fi
if test "${KW_V12:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py kw-v10-opt.py kw-v10-opt-test.zig kw-v10-linux.py kw-v11-opt.py kw-v11-opt-test.zig kw-v11-linux.py kw-v12-opt.py kw-v12-opt-test.zig kw-v12-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v12'
fi
if test "${KW_V13:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py kw-v10-opt.py kw-v10-opt-test.zig kw-v10-linux.py kw-v11-opt.py kw-v11-opt-test.zig kw-v11-linux.py kw-v12-opt.py kw-v12-opt-test.zig kw-v12-linux.py kw-v13-opt.py kw-v13-opt-test.zig kw-v13-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v13'
fi
if test "${KW_V14:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py kw-v10-opt.py kw-v10-opt-test.zig kw-v10-linux.py kw-v11-opt.py kw-v11-opt-test.zig kw-v11-linux.py kw-v12-opt.py kw-v12-opt-test.zig kw-v12-linux.py kw-v13-opt.py kw-v13-opt-test.zig kw-v13-linux.py kw-v14-opt.py kw-v14-opt-test.zig kw-v14-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v14'
fi
if test "${KW_V15:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py kw-v10-opt.py kw-v10-opt-test.zig kw-v10-linux.py kw-v11-opt.py kw-v11-opt-test.zig kw-v11-linux.py kw-v12-opt.py kw-v12-opt-test.zig kw-v12-linux.py kw-v13-opt.py kw-v13-opt-test.zig kw-v13-linux.py kw-v14-opt.py kw-v14-opt-test.zig kw-v14-linux.py kw-v15-opt.py kw-v15-opt-test.zig kw-v15-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v15'
fi
if test "${KW_V16:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py kw-v10-opt.py kw-v10-opt-test.zig kw-v10-linux.py kw-v11-opt.py kw-v11-opt-test.zig kw-v11-linux.py kw-v12-opt.py kw-v12-opt-test.zig kw-v12-linux.py kw-v13-opt.py kw-v13-opt-test.zig kw-v13-linux.py kw-v14-opt.py kw-v14-opt-test.zig kw-v14-linux.py kw-v15-opt.py kw-v15-opt-test.zig kw-v15-linux.py kw-v16-opt.py kw-v16-opt-test.zig kw-v16-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v16'
fi
if test "${KW_V17:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py kw-v10-opt.py kw-v10-opt-test.zig kw-v10-linux.py kw-v11-opt.py kw-v11-opt-test.zig kw-v11-linux.py kw-v12-opt.py kw-v12-opt-test.zig kw-v12-linux.py kw-v13-opt.py kw-v13-opt-test.zig kw-v13-linux.py kw-v14-opt.py kw-v14-opt-test.zig kw-v14-linux.py kw-v15-opt.py kw-v15-opt-test.zig kw-v15-linux.py kw-v16-opt.py kw-v16-opt-test.zig kw-v16-linux.py kw-v17-opt.py kw-v17-opt-test.zig kw-v17-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v17'
fi
if test "${KW_V18:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py kw-v10-opt.py kw-v10-opt-test.zig kw-v10-linux.py kw-v11-opt.py kw-v11-opt-test.zig kw-v11-linux.py kw-v12-opt.py kw-v12-opt-test.zig kw-v12-linux.py kw-v13-opt.py kw-v13-opt-test.zig kw-v13-linux.py kw-v14-opt.py kw-v14-opt-test.zig kw-v14-linux.py kw-v15-opt.py kw-v15-opt-test.zig kw-v15-linux.py kw-v16-opt.py kw-v16-opt-test.zig kw-v16-linux.py kw-v17-opt.py kw-v17-opt-test.zig kw-v17-linux.py kw-v18-opt.py kw-v18-opt-test.zig kw-v18-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v18'
fi
if test "${KW_V19:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py kw-v10-opt.py kw-v10-opt-test.zig kw-v10-linux.py kw-v11-opt.py kw-v11-opt-test.zig kw-v11-linux.py kw-v12-opt.py kw-v12-opt-test.zig kw-v12-linux.py kw-v13-opt.py kw-v13-opt-test.zig kw-v13-linux.py kw-v14-opt.py kw-v14-opt-test.zig kw-v14-linux.py kw-v15-opt.py kw-v15-opt-test.zig kw-v15-linux.py kw-v16-opt.py kw-v16-opt-test.zig kw-v16-linux.py kw-v17-opt.py kw-v17-opt-test.zig kw-v17-linux.py kw-v18-opt.py kw-v18-opt-test.zig kw-v18-linux.py kw-v19-opt.py kw-v19-opt-test.zig kw-v19-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v19'
fi
if test "${KW_V20:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py kw-v10-opt.py kw-v10-opt-test.zig kw-v10-linux.py kw-v11-opt.py kw-v11-opt-test.zig kw-v11-linux.py kw-v12-opt.py kw-v12-opt-test.zig kw-v12-linux.py kw-v13-opt.py kw-v13-opt-test.zig kw-v13-linux.py kw-v14-opt.py kw-v14-opt-test.zig kw-v14-linux.py kw-v15-opt.py kw-v15-opt-test.zig kw-v15-linux.py kw-v16-opt.py kw-v16-opt-test.zig kw-v16-linux.py kw-v17-opt.py kw-v17-opt-test.zig kw-v17-linux.py kw-v18-opt.py kw-v18-opt-test.zig kw-v18-linux.py kw-v19-opt.py kw-v19-opt-test.zig kw-v19-linux.py kw-v20-opt.py kw-v20-opt-test.zig kw-v20-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v20'
fi
if test "${KW_V21:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py kw-v10-opt.py kw-v10-opt-test.zig kw-v10-linux.py kw-v11-opt.py kw-v11-opt-test.zig kw-v11-linux.py kw-v12-opt.py kw-v12-opt-test.zig kw-v12-linux.py kw-v13-opt.py kw-v13-opt-test.zig kw-v13-linux.py kw-v14-opt.py kw-v14-opt-test.zig kw-v14-linux.py kw-v15-opt.py kw-v15-opt-test.zig kw-v15-linux.py kw-v16-opt.py kw-v16-opt-test.zig kw-v16-linux.py kw-v17-opt.py kw-v17-opt-test.zig kw-v17-linux.py kw-v18-opt.py kw-v18-opt-test.zig kw-v18-linux.py kw-v19-opt.py kw-v19-opt-test.zig kw-v19-linux.py kw-v20-opt.py kw-v20-opt-test.zig kw-v20-linux.py kw-v21-opt.py kw-v21-opt-test.zig kw-v21-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v21'
fi
if test "${KW_V22:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py kw-v10-opt.py kw-v10-opt-test.zig kw-v10-linux.py kw-v11-opt.py kw-v11-opt-test.zig kw-v11-linux.py kw-v12-opt.py kw-v12-opt-test.zig kw-v12-linux.py kw-v13-opt.py kw-v13-opt-test.zig kw-v13-linux.py kw-v14-opt.py kw-v14-opt-test.zig kw-v14-linux.py kw-v15-opt.py kw-v15-opt-test.zig kw-v15-linux.py kw-v16-opt.py kw-v16-opt-test.zig kw-v16-linux.py kw-v17-opt.py kw-v17-opt-test.zig kw-v17-linux.py kw-v18-opt.py kw-v18-opt-test.zig kw-v18-linux.py kw-v19-opt.py kw-v19-opt-test.zig kw-v19-linux.py kw-v20-opt.py kw-v20-opt-test.zig kw-v20-linux.py kw-v21-opt.py kw-v21-opt-test.zig kw-v21-linux.py kw-v22-opt.py kw-v22-opt-test.zig kw-v22-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v22'
fi
if test "${KW_V23:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py kw-v10-opt.py kw-v10-opt-test.zig kw-v10-linux.py kw-v11-opt.py kw-v11-opt-test.zig kw-v11-linux.py kw-v12-opt.py kw-v12-opt-test.zig kw-v12-linux.py kw-v13-opt.py kw-v13-opt-test.zig kw-v13-linux.py kw-v14-opt.py kw-v14-opt-test.zig kw-v14-linux.py kw-v15-opt.py kw-v15-opt-test.zig kw-v15-linux.py kw-v16-opt.py kw-v16-opt-test.zig kw-v16-linux.py kw-v17-opt.py kw-v17-opt-test.zig kw-v17-linux.py kw-v18-opt.py kw-v18-opt-test.zig kw-v18-linux.py kw-v19-opt.py kw-v19-opt-test.zig kw-v19-linux.py kw-v20-opt.py kw-v20-opt-test.zig kw-v20-linux.py kw-v21-opt.py kw-v21-opt-test.zig kw-v21-linux.py kw-v22-opt.py kw-v22-opt-test.zig kw-v22-linux.py kw-v23-opt.py kw-v23-opt-test.zig kw-v23-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v23'
fi
if test "${KW_V24:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py kw-v10-opt.py kw-v10-opt-test.zig kw-v10-linux.py kw-v11-opt.py kw-v11-opt-test.zig kw-v11-linux.py kw-v12-opt.py kw-v12-opt-test.zig kw-v12-linux.py kw-v13-opt.py kw-v13-opt-test.zig kw-v13-linux.py kw-v14-opt.py kw-v14-opt-test.zig kw-v14-linux.py kw-v15-opt.py kw-v15-opt-test.zig kw-v15-linux.py kw-v16-opt.py kw-v16-opt-test.zig kw-v16-linux.py kw-v17-opt.py kw-v17-opt-test.zig kw-v17-linux.py kw-v18-opt.py kw-v18-opt-test.zig kw-v18-linux.py kw-v19-opt.py kw-v19-opt-test.zig kw-v19-linux.py kw-v20-opt.py kw-v20-opt-test.zig kw-v20-linux.py kw-v21-opt.py kw-v21-opt-test.zig kw-v21-linux.py kw-v22-opt.py kw-v22-opt-test.zig kw-v22-linux.py kw-v23-opt.py kw-v23-opt-test.zig kw-v23-linux.py kw-v24-opt.py kw-v24-opt-test.zig kw-v24-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants='v24'
fi
if test "${KW_V25:-0}" = 1 || test "${KW_V26:-0}" = 1 || test "${KW_V26STATS:-0}" = 1 || test "${KW_V27:-0}" = 1 || test "${KW_V27STATS:-0}" = 1 || test "${KW_V29:-0}" = 1 || test "${KW_V29STATS:-0}" = 1 || test "${KW_V30:-0}" = 1 || test "${KW_V30STATS:-0}" = 1 || test "${KW_V31:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-cohere.py kw-cohere.inc kw-cohere-test.zig kw-cache.py kw-cache-test.zig kw-near-test.zig kw-remap-test.zig kw-v3-isa.py kw-v3-pauth.zig kw-v3-isa-test.zig kw-v3-linux.py kw-v4-fp16.py kw-v4-fp16-test.zig kw-v4-chain.py kw-v4-chain-test.zig kw-v4-linux.py kw-v5-opt.py kw-v5-opt-test.zig kw-v5-linux.py kw-v6-opt.py kw-v6-opt-test.zig kw-v6-linux.py kw-v7-opt.py kw-v7-opt-test.zig kw-v7-linux.py kw-v8-opt.py kw-v8-opt-test.zig kw-v8-linux.py kw-v9-opt.py kw-v9-opt-test.zig kw-v9-linux.py kw-v10-opt.py kw-v10-opt-test.zig kw-v10-linux.py kw-v11-opt.py kw-v11-opt-test.zig kw-v11-linux.py kw-v12-opt.py kw-v12-opt-test.zig kw-v12-linux.py kw-v13-opt.py kw-v13-opt-test.zig kw-v13-linux.py kw-v14-opt.py kw-v14-opt-test.zig kw-v14-linux.py kw-v15-opt.py kw-v15-opt-test.zig kw-v15-linux.py kw-v16-opt.py kw-v16-opt-test.zig kw-v16-linux.py kw-v17-opt.py kw-v17-opt-test.zig kw-v17-linux.py kw-v18-opt.py kw-v18-opt-test.zig kw-v18-linux.py kw-v19-opt.py kw-v19-opt-test.zig kw-v19-linux.py kw-v20-opt.py kw-v20-opt-test.zig kw-v20-linux.py kw-v21-opt.py kw-v21-opt-test.zig kw-v21-linux.py kw-v22-opt.py kw-v22-opt-test.zig kw-v22-linux.py kw-v23-opt.py kw-v23-opt-test.zig kw-v23-linux.py kw-v24-opt.py kw-v24-opt-test.zig kw-v24-linux.py kw-v25-opt.py kw-v25-opt-test.zig kw-v25-linux.py; do docker cp "$file" "$container:/build/$file"; done
  variants=''
  if test "${KW_V25:-0}" = 1; then variants="$variants v25"; fi
  if test "${KW_V26:-0}" = 1 || test "${KW_V26STATS:-0}" = 1 || test "${KW_V27:-0}" = 1 || test "${KW_V27STATS:-0}" = 1 || test "${KW_V29:-0}" = 1 || test "${KW_V29STATS:-0}" = 1 || test "${KW_V30:-0}" = 1 || test "${KW_V30STATS:-0}" = 1 || test "${KW_V31:-0}" = 1; then
    for file in kw-v26-opt.py kw-v26-opt-test.zig kw-v26-baseline.py kw-v26-baseline-test.zig kw-v26-linux.py kw-v26-emitter.py jit-emitter.zig; do
      if test -f "$file"; then docker cp "$file" "$container:/build/$file"; fi
    done
    if test "${KW_V26:-0}" = 1; then variants="$variants v26"; fi
  fi
  if test "${KW_V26STATS:-0}" = 1; then
    docker cp kw-v27-stats.py "$container:/build/kw-v27-stats.py"
    variants="$variants v26stats"
  fi
  if test "${KW_V27:-0}" = 1 || test "${KW_V27STATS:-0}" = 1 || test "${KW_V29:-0}" = 1 || test "${KW_V29STATS:-0}" = 1 || test "${KW_V30:-0}" = 1 || test "${KW_V30STATS:-0}" = 1 || test "${KW_V31:-0}" = 1; then
    for file in kw-v27-leaf.py kw-v27-leaf-test.zig kw-v27-policy.py kw-v27-policy-test.zig kw-v27-linux.py kw-v27-codegen.py kw-v27-codegen-test.zig kw-v27-stats.py; do
      if test -f "$file"; then docker cp "$file" "$container:/build/$file"; fi
    done
    if test "${KW_V27:-0}" = 1; then variants="$variants v27"; fi
    if test "${KW_V27STATS:-0}" = 1; then variants="$variants v27stats"; fi
  fi
  if test "${KW_V29:-0}" = 1 || test "${KW_V29STATS:-0}" = 1 || test "${KW_V30:-0}" = 1 || test "${KW_V30STATS:-0}" = 1 || test "${KW_V31:-0}" = 1; then
    for file in kw-v29-mem.py kw-v29-mem-test.zig kw-v29-dispatch.py kw-v29-dispatch-test.zig kw-v29-objc-fp.py kw-v29-objc-fp-test.zig kw-v29-linux.py; do
      if test -f "$file"; then docker cp "$file" "$container:/build/$file"; fi
    done
    if test "${KW_V29:-0}" = 1; then variants="$variants v29"; fi
    if test "${KW_V29STATS:-0}" = 1; then variants="$variants v29stats"; fi
  fi
  if test "${KW_V30:-0}" = 1 || test "${KW_V30STATS:-0}" = 1 || test "${KW_V31:-0}" = 1; then
    for file in kw-v30-opt.py kw-v30-opt-test.zig kw-v30-objc-preopt.py kw-v30-objc-preopt-test.zig kw-v30-linux.py kw-v30-stats.py; do
      if test -f "$file"; then docker cp "$file" "$container:/build/$file"; fi
    done
    if test "${KW_V30:-0}" = 1; then variants="$variants v30"; fi
    if test "${KW_V30STATS:-0}" = 1; then variants="$variants v30stats"; fi
  fi
  if test "${KW_V31:-0}" = 1; then
    for file in kw-v31-opt.py kw-v31-opt-test.zig; do
      if test -f "$file"; then docker cp "$file" "$container:/build/$file"; fi
    done
    variants="$variants v31"
  fi
  variants="${variants# }"
fi
if test "${KW_CACHE:-0}" = 1; then KW_COHERE=1; fi
if test "${KW_COHERE:-0}" = 1; then KW_FOLD=1; fi
if test "${KW_STACK:-0}" = 1 || test "${KW_NEAR:-0}" = 1 || test "${KW_REASONS:-0}" = 1; then KW_FOLD=1; fi
if test "${KW_HEAT:-0}" = 1 || test "${KW_FOLD:-0}" = 1; then variants="$variants base262"; fi
if test "${KW_HEAT:-0}" = 1; then variants="$variants heat"; fi
if test "${KW_FOLD:-0}" = 1 || test "${KW_SCHED:-0}" = 1; then
  for file in kw-fold.py kw-fold-test.zig kw-compare.S;do docker cp "$file" "$container:/build/$file";done
  variants="$variants fold"
fi
if test "${KW_COHERE:-0}" = 1; then
  for file in kw-cohere.py kw-cohere.inc kw-cohere-test.zig;do docker cp "$file" "$container:/build/$file";done
  variants="$variants cohere"
fi
if test "${KW_CACHE:-0}" = 1; then
  for file in kw-cache.py kw-cache-test.zig;do docker cp "$file" "$container:/build/$file";done
  variants="$variants cache"
fi
if test "${KW_SLIM:-0}" = 1; then
  for file in kw-slim.py kw-cache-test.zig;do docker cp "$file" "$container:/build/$file";done
  variants="$variants slim"
fi
if test "${KW_REMAP:-0}" = 1; then variants="$variants remap";fi
if test "${KW_SPARE:-0}" = 1; then variants="$variants spare";fi
if test "${KW_GUARD:-0}" = 1; then variants="$variants guard";fi
if test "${KW_STACK:-0}" = 1; then
  for file in kw-stack.py kw-stack-test.zig;do docker cp "$file" "$container:/build/$file";done
  variants="$variants stack"
fi
if test "${KW_NEAR:-0}" = 1; then
  for file in kw-near.py kw-near-test.zig kw-near.S kw-near.sh;do docker cp "$file" "$container:/build/$file";done
  variants="$variants near"
fi
if test "${KW_SCHED:-0}" = 1; then
  for file in kw-sched.sh kw-sched.inc;do docker cp "$file" "$container:/build/$file";done
  variants="$variants sched"
  if test "${KW_NEAR:-0}" = 1; then variants="$variants near-sched";fi
  if test "${KW_REASONS:-0}" = 1; then variants="$variants reasons";fi
fi
docker exec -e DEBIAN_FRONTEND=noninteractive \
  -e KW_V26_SHADOW_GROW="${KW_V26_SHADOW_GROW:-0}" -e KW_V26_SHARED_RECIPES="${KW_V26_SHARED_RECIPES:-0}" -e KW_V26_FLAT_OPT="${KW_V26_FLAT_OPT:-1}" -e KW_V26_SUPEROPS="${KW_V26_SUPEROPS:-0}" -e KW_V26_EMITTER="${KW_V26_EMITTER:-1}" \
  -e KW_V27_LEAF_INLINE="${KW_V27_LEAF_INLINE:-1}" -e KW_V27_OBJC_FUSE="${KW_V27_OBJC_FUSE:-1}" -e KW_V27_LEAF_MAX_INSNS="${KW_V27_LEAF_MAX_INSNS:-24}" \
  -e KW_V27_SAFE_GROW="${KW_V27_SAFE_GROW:-1}" -e KW_V27_DENSITY_GATE="${KW_V27_DENSITY_GATE:-0}" -e KW_V27_SELECTIVE_ADMIT="${KW_V27_SELECTIVE_ADMIT:-0}" -e KW_V27_SLIDE="${KW_V27_SLIDE:-1}" -e KW_V27_MIN_INSNS="${KW_V27_MIN_INSNS:-16}" \
  -e KW_V27_DENSE_LOCALS="${KW_V27_DENSE_LOCALS:-1}" -e KW_V27_PRECISE_INDIRECT="${KW_V27_PRECISE_INDIRECT:-1}" -e KW_V27_BRANCH_HINTS="${KW_V27_BRANCH_HINTS:-1}" \
  -e KW_V29_MEM32_I32="${KW_V29_MEM32_I32:-1}" -e KW_V29_TLB_REFILL="${KW_V29_TLB_REFILL:-1}" -e KW_V29_TLB_COALESCE="${KW_V29_TLB_COALESCE:-1}" \
  -e KW_V29_4WAY="${KW_V29_4WAY:-1}" -e KW_V29_SHARED_PROGRESS="${KW_V29_SHARED_PROGRESS:-1}" -e KW_V29_XFER_CACHE="${KW_V29_XFER_CACHE:-1}" -e KW_V29_PROLOGUE_PRUNE="${KW_V29_PROLOGUE_PRUNE:-1}" \
  -e KW_V29_JIT_OBJC="${KW_V29_JIT_OBJC:-1}" -e KW_V29_JIT_OBJC_RC="${KW_V29_JIT_OBJC_RC:-1}" -e KW_V29_FP_V128="${KW_V29_FP_V128:-1}" -e KW_V29_FP_INF="${KW_V29_FP_INF:-1}" \
  -e KW_V29_LINUX_BARRIERS="${KW_V29_LINUX_BARRIERS:-1}" -e KW_V29_LINUX_SCHED_CLOCK="${KW_V29_LINUX_SCHED_CLOCK:-1}" -e KW_V29_LINUX_BOOTID="${KW_V29_LINUX_BOOTID:-1}" \
  -e KW_V30_SHARED_CHAIN="${KW_V30_SHARED_CHAIN:-0}" -e KW_V30_OBJC_COMPACT="${KW_V30_OBJC_COMPACT:-1}" -e KW_V30_XFER_HASH="${KW_V30_XFER_HASH:-1}" \
  -e KW_V30_MEM_OPT="${KW_V30_MEM_OPT:-1}" -e KW_V30_BASE_DELTA_PC="${KW_V30_BASE_DELTA_PC:-1}" -e KW_V30_PROGRESS_KEEP="${KW_V30_PROGRESS_KEEP:-0}" \
  -e KW_V30_OBJC_PREOPT="${KW_V30_OBJC_PREOPT:-1}" -e KW_V30_OBJC_RC_FAST="${KW_V30_OBJC_RC_FAST:-1}" -e KW_V30_FP_EXTRA="${KW_V30_FP_EXTRA:-1}" \
  -e KW_V30_LINUX_PARK_FIX="${KW_V30_LINUX_PARK_FIX:-1}" \
  -e KW_V31_PAC_FOLD="${KW_V31_PAC_FOLD:-1}" -e KW_V31_RET_DEAD_NZCV="${KW_V31_RET_DEAD_NZCV:-1}" \
  -e KW_SKIP_TESTS="${KW_SKIP_TESTS:-0}" \
  -e KW_VARIANTS="$variants" -e KW_TEST_JOBS="${KW_TEST_JOBS:-2}" -i "$container" bash -seu <<'BUILD'
set -o pipefail
if [[ ! -x /build/vendor/toolchain/zig/zig || ! -x /build/vendor/toolchain/node/bin/node || ! -x /build/vendor/toolchain/bin/wasm-ld ]]; then
  apt-get update -qq
  apt-get install --no-install-recommends -y ca-certificates git curl xz-utils zstd gzip tar bzip2 unzip python3 make gcc g++ libc6-dev libssl-dev libelf-dev flex bison bc m4 cmake ninja-build llvm-22-dev clang-22 libzstd-dev libedit-dev zlib1g-dev libxml2-dev pkg-config lld-22 qemu-user
  (
    cd /tmp
    d=node-v24.22.2-linux-arm64
    mkdir -p /build/vendor/toolchain/node
    curl -fsSL --retry 2 "https://nodejs.org/dist/v24.22.2/$d.tar.xz" -o "$d.tar.xz"
    curl -fsSL --retry 2 https://nodejs.org/dist/v24.22.2/SHASUMS256.txt |grep "  $d.tar.xz$" |sha256sum -c -
    tar xf "$d.tar.xz" --strip-components=1 -C /build/vendor/toolchain/node "$d/bin/node"
  )
fi
export PATH=/usr/lib/llvm-22/bin:/build/vendor/toolchain/zig:/build/vendor/toolchain/node/bin:$PATH
export LINUX_REPO=https://github.com/gregkh/linux.git KW_EXTRA_CONFIG=android.config JOBS=5
if [[ ! -x /build/vendor/toolchain/zig/zig || ! -x /build/vendor/toolchain/bin/wasm-ld ]]; then
  bash kw-toolchain.sh
fi
python3 kw-wide.py /wide
if [[ " $KW_VARIANTS " == *' ring '* ]]; then python3 kw-wide.py /ring --ring; fi
python3 kw-linear.py /linear
if [[ " $KW_VARIANTS " == *' heat '* ]]; then python3 kw-heat.py /heat; fi
if [[ " $KW_VARIANTS " == *' fold '* ]]; then python3 kw-fold.py /fold; fi
if [[ " $KW_VARIANTS " == *' cohere '* ]]; then python3 kw-cohere.py /cohere; fi
if [[ " $KW_VARIANTS " == *' cache '* ]]; then python3 kw-cache.py /cache; fi
if [[ " $KW_VARIANTS " == *' v3isa '* ]]; then python3 kw-v3-isa.py /v3isa; fi
if [[ " $KW_VARIANTS " == *' v4 '* ]]; then python3 kw-v4-chain.py /v4; fi
if [[ " $KW_VARIANTS " == *' v5 '* ]]; then python3 kw-v5-opt.py /v5; fi
if [[ " $KW_VARIANTS " == *' v6 '* ]]; then python3 kw-v6-opt.py /v6; fi
if [[ " $KW_VARIANTS " == *' v7 '* ]]; then python3 kw-v7-opt.py /v7; fi
if [[ " $KW_VARIANTS " == *' v8 '* ]]; then python3 kw-v8-opt.py /v8; fi
if [[ " $KW_VARIANTS " == *' v9 '* ]]; then python3 kw-v9-opt.py /v9; fi
if [[ " $KW_VARIANTS " == *' v10 '* ]]; then python3 kw-v10-opt.py /v10; fi
if [[ " $KW_VARIANTS " == *' v11 '* ]]; then python3 kw-v11-opt.py /v11; fi
if [[ " $KW_VARIANTS " == *' v12 '* ]]; then python3 kw-v12-opt.py /v12; fi
if [[ " $KW_VARIANTS " == *' v13 '* ]]; then python3 kw-v13-opt.py /v13; fi
if [[ " $KW_VARIANTS " == *' v14 '* ]]; then python3 kw-v14-opt.py /v14; fi
if [[ " $KW_VARIANTS " == *' v15 '* ]]; then python3 kw-v15-opt.py /v15; fi
if [[ " $KW_VARIANTS " == *' v16 '* ]]; then python3 kw-v16-opt.py /v16; fi
if [[ " $KW_VARIANTS " == *' v17 '* ]]; then python3 kw-v17-opt.py /v17; fi
if [[ " $KW_VARIANTS " == *' v18 '* ]]; then python3 kw-v18-opt.py /v18; fi
if [[ " $KW_VARIANTS " == *' v19 '* ]]; then python3 kw-v19-opt.py /v19; fi
if [[ " $KW_VARIANTS " == *' v20 '* ]]; then python3 kw-v20-opt.py /v20; fi
if [[ " $KW_VARIANTS " == *' v21 '* ]]; then python3 kw-v21-opt.py /v21; fi
if [[ " $KW_VARIANTS " == *' v22 '* ]]; then python3 kw-v22-opt.py /v22; fi
if [[ " $KW_VARIANTS " == *' v23 '* ]]; then python3 kw-v23-opt.py /v23; fi
if [[ " $KW_VARIANTS " == *' v24 '* ]]; then python3 kw-v24-opt.py /v24; fi
if [[ " $KW_VARIANTS " == *' v25 '* ]]; then python3 kw-v25-opt.py /v25; fi
if [[ " $KW_VARIANTS " == *' v26 '* ]]; then
  python3 kw-v26-opt.py /v26 && python3 kw-v26-baseline.py /v26
  if [[ -f /build/kw-v26-emitter.py && "${KW_V26_EMITTER:-1}" != 0 ]]; then python3 kw-v26-emitter.py /v26; fi
fi
if [[ " $KW_VARIANTS " == *' v26stats '* ]]; then
  python3 kw-v26-opt.py /v26stats && python3 kw-v26-baseline.py /v26stats
  if [[ -f /build/kw-v26-emitter.py && "${KW_V26_EMITTER:-1}" != 0 ]]; then python3 kw-v26-emitter.py /v26stats; fi
  python3 kw-v27-stats.py /v26stats
fi
if [[ " $KW_VARIANTS " == *' v27 '* ]]; then
  python3 kw-v26-opt.py /v27
  python3 kw-v26-baseline.py /v27
  python3 kw-v27-leaf.py /v27
  python3 kw-v27-policy.py /v27
  python3 kw-v27-codegen.py /v27
  if [[ -f /build/kw-v26-emitter.py && "${KW_V26_EMITTER:-1}" != 0 ]]; then python3 kw-v26-emitter.py /v27; fi
fi
if [[ " $KW_VARIANTS " == *' v27stats '* ]]; then
  python3 kw-v26-opt.py /v27stats
  python3 kw-v26-baseline.py /v27stats
  python3 kw-v27-leaf.py /v27stats
  python3 kw-v27-policy.py /v27stats
  python3 kw-v27-codegen.py /v27stats
  if [[ -f /build/kw-v26-emitter.py && "${KW_V26_EMITTER:-1}" != 0 ]]; then python3 kw-v26-emitter.py /v27stats; fi
  python3 kw-v27-stats.py /v27stats
fi
if [[ " $KW_VARIANTS " == *' v29 '* || " $KW_VARIANTS " == *' v29stats '* || " $KW_VARIANTS " == *' v30 '* || " $KW_VARIANTS " == *' v30stats '* || " $KW_VARIANTS " == *' v31 '* ]]; then
  if [[ ! -x /build/vendor/toolchain/binaryen-134a/bin/wasm-opt ]]; then
    mkdir -p /build/vendor/toolchain/binaryen-134a
    curl -fsSL --retry 3 https://github.com/WebAssembly/binaryen/releases/download/version_134.a/binaryen-version_134.a-aarch64-linux.tar.gz -o /tmp/binaryen-134a.tar.gz
    echo '9dee1c7735f4aaff2a18bd62b6087147f49dff66e709de436ffa7560a208c4df  /tmp/binaryen-134a.tar.gz' | sha256sum -c -
    tar -xzf /tmp/binaryen-134a.tar.gz -C /build/vendor/toolchain/binaryen-134a --strip-components=1
    rm -f /tmp/binaryen-134a.tar.gz
  fi
fi
if [[ " $KW_VARIANTS " == *' v29 '* ]]; then
  python3 kw-v26-opt.py /v29
  python3 kw-v26-baseline.py /v29
  python3 kw-v27-leaf.py /v29
  python3 kw-v27-policy.py /v29
  python3 kw-v27-codegen.py /v29
  python3 kw-v29-mem.py /v29
  python3 kw-v29-dispatch.py /v29
  python3 kw-v29-objc-fp.py /v29
  if [[ -f /build/kw-v26-emitter.py && "${KW_V26_EMITTER:-1}" != 0 ]]; then python3 kw-v26-emitter.py /v29; fi
fi
if [[ " $KW_VARIANTS " == *' v29stats '* ]]; then
  python3 kw-v26-opt.py /v29stats
  python3 kw-v26-baseline.py /v29stats
  python3 kw-v27-leaf.py /v29stats
  python3 kw-v27-policy.py /v29stats
  python3 kw-v27-codegen.py /v29stats
  python3 kw-v29-mem.py /v29stats
  python3 kw-v29-dispatch.py /v29stats
  python3 kw-v29-objc-fp.py /v29stats
  if [[ -f /build/kw-v26-emitter.py && "${KW_V26_EMITTER:-1}" != 0 ]]; then python3 kw-v26-emitter.py /v29stats; fi
  python3 kw-v27-stats.py /v29stats
fi
if [[ " $KW_VARIANTS " == *' v30 '* ]]; then
  python3 kw-v26-opt.py /v30
  python3 kw-v26-baseline.py /v30
  python3 kw-v27-leaf.py /v30
  python3 kw-v27-policy.py /v30
  python3 kw-v27-codegen.py /v30
  python3 kw-v29-mem.py /v30
  python3 kw-v29-dispatch.py /v30
  python3 kw-v29-objc-fp.py /v30
  python3 kw-v30-opt.py /v30
  python3 kw-v30-objc-preopt.py /v30
  if [[ -f /build/kw-v26-emitter.py && "${KW_V26_EMITTER:-1}" != 0 ]]; then python3 kw-v26-emitter.py /v30; fi
fi
if [[ " $KW_VARIANTS " == *' v31 '* ]]; then
  python3 kw-v26-opt.py /v31
  python3 kw-v26-baseline.py /v31
  python3 kw-v27-leaf.py /v31
  python3 kw-v27-policy.py /v31
  python3 kw-v27-codegen.py /v31
  python3 kw-v29-mem.py /v31
  python3 kw-v29-dispatch.py /v31
  python3 kw-v29-objc-fp.py /v31
  python3 kw-v30-opt.py /v31
  python3 kw-v30-objc-preopt.py /v31
  python3 kw-v31-opt.py /v31
  if [[ -f /build/kw-v26-emitter.py && "${KW_V26_EMITTER:-1}" != 0 ]]; then python3 kw-v26-emitter.py /v31; fi
fi
if [[ " $KW_VARIANTS " == *' v30stats '* ]]; then
  python3 kw-v26-opt.py /v30stats
  python3 kw-v26-baseline.py /v30stats
  python3 kw-v27-leaf.py /v30stats
  python3 kw-v27-policy.py /v30stats
  python3 kw-v27-codegen.py /v30stats
  python3 kw-v29-mem.py /v30stats
  python3 kw-v29-dispatch.py /v30stats
  python3 kw-v29-objc-fp.py /v30stats
  if [[ -f /build/kw-v26-emitter.py && "${KW_V26_EMITTER:-1}" != 0 ]]; then python3 kw-v26-emitter.py /v30stats; fi
  python3 kw-v30-stats.py /v30stats
fi
if [[ " $KW_VARIANTS " == *' slim '* ]]; then python3 kw-slim.py /slim; fi
if [[ " $KW_VARIANTS " == *' stack '* ]]; then python3 kw-stack.py /stack; fi
if [[ " $KW_VARIANTS " == *' near '* ]]; then python3 kw-near.py /near; fi
if [[ " $KW_VARIANTS " == *' remap '* ]]; then python3 kw-remap.py /remap; fi
if [[ " $KW_VARIANTS " == *' spare '* ]]; then python3 kw-spare.py /spare; fi
if [[ " $KW_VARIANTS " == *' guard '* ]]; then python3 kw-guard.py /guard; fi
if [[ " $KW_VARIANTS " == *' broadcast '* ]]; then python3 kw-broadcast.py /broadcast; fi
if [[ " $KW_VARIANTS " == *' xlate '* ]]; then python3 kw-xlate.py /xlate; fi
if [[ " $KW_VARIANTS " == *' slide '* ]]; then python3 kw-slide.py /slide; fi
if [[ " $KW_VARIANTS " == *' span '* ]]; then python3 kw-span.py /span; fi
if [[ " $KW_VARIANTS " == *' runs '* ]]; then python3 kw-runs.py /runs; fi
if [[ " $KW_VARIANTS " == *' pairs '* ]]; then python3 kw-pairs.py /pairs; fi
if [[ " $KW_VARIANTS " == *' history '* ]]; then python3 kw-history.py /history; fi
if [[ " $KW_VARIANTS " == *' moves '* ]]; then python3 kw-moves.py /moves; fi
if [[ " $KW_VARIANTS " == *' retain '* ]]; then python3 kw-retain.py /retain; fi
for name in $KW_VARIANTS; do
  cd /build
  case "$name" in
    reasons)
      python3 kw-reasons.py /reasons
      (cd /reasons && zig build -j4 -Dkwemu-jit=true -Dkwemu-jit-threshold=262144 -Dkwemu-atomics=true -Dkwemu-stats=false --prefix /build/vendor/build/core-reasons &&
        zig build test -j2 -Dkwemu-jit=true -Dkwemu-jit-threshold=262144 --summary all)
      bash kw-sched.sh reasons
      continue;;
    sched|near-sched)
      bash kw-sched.sh "$name"
      continue;;
    devices)
      bash kw-devices.sh
      continue;;
    compact|split)
      bash kw-layout.sh /build/vendor/build/kernel-smp/vmlinux "$name"
      continue;;
  esac
  case "$name" in wide|linear|ring|retain|moves|history|pairs|runs|span|slide|xlate|broadcast|heat|fold|cohere|cache|v3isa|v4|v5|v6|v7|v8|v9|v10|v11|v12|v13|v14|v15|v16|v17|v18|v19|v20|v21|v22|v23|v24|v25|v26|v26stats|v27|v27stats|v29|v29stats|v30|v30stats|v31|slim|stack|near|remap|spare|guard) cd "/$name";; bstats) cd /broadcast;; xstats) cd /xlate;; slidestats) cd /slide;; esac
  counters=false
  if [[ "$name" == stats || "$name" == slidestats || "$name" == xstats || "$name" == bstats || "$name" == pairs || "$name" == v26stats || "$name" == v27stats || "$name" == v29stats || "$name" == v30stats ]]; then counters=true; fi
  export KSRC=/build/vendor/src/linux-wasm-kernel KW_BUILD=/build/vendor/build
  prefix=/build/vendor/build/core-$name
  budget=65536
  if [[ "$name" == base262 || "$name" == heat || "$name" == fold || "$name" == cohere || "$name" == cache || "$name" == v3isa || "$name" == v4 || "$name" == v5 || "$name" == v6 || "$name" == v7 || "$name" == v8 || "$name" == v9 || "$name" == v10 || "$name" == v11 || "$name" == v12 || "$name" == v13 || "$name" == v14 || "$name" == v15 || "$name" == v16 || "$name" == v17 || "$name" == v18 || "$name" == v19 || "$name" == v20 || "$name" == v21 || "$name" == v22 || "$name" == v23 || "$name" == v24 || "$name" == v25 || "$name" == v26 || "$name" == v26stats || "$name" == v27 || "$name" == v27stats || "$name" == v29 || "$name" == v29stats || "$name" == v30 || "$name" == v30stats || "$name" == v31 || "$name" == slim || "$name" == stack || "$name" == near || "$name" == remap || "$name" == spare || "$name" == guard ]]; then budget=262144;fi
  zig build -j4 -Dkwemu-jit=true -Dkwemu-jit-threshold="$budget" -Dkwemu-atomics=true -Dkwemu-stats="$counters" --prefix "$prefix"
  if [[ "$name" != base && "$name" != base262 && "$name" != stats && "$name" != v26stats && "$name" != v27stats && "$name" != v29stats && "$name" != v30stats && "${KW_SKIP_TESTS:-0}" != 1 ]]; then
    zig build test -j"${KW_TEST_JOBS:-2}" -Dkwemu-jit=true -Dkwemu-jit-threshold="$budget" --summary all
  fi
  if [[ "$name" == v3isa ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v3isa/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v3-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v4 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v4/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v4-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v5 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v5/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v5-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v6 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v6/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v6-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v7 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v7/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v7-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v8 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v8/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v8-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v9 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v9/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v9-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v10 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v10/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v10-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v11 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v11/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v11-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v12 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v12/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v12-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v13 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v13/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v13-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v14 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v14/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v14-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v15 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v15/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v15-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v16 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v16/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v16-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v17 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v17/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v17-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v18 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v18/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v18-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v19 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v19/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v19-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v20 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v20/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v20-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v21 ]]; then
    python3 -c '
from pathlib import Path
p = Path("/v21/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v21-linux.py \"$ksrc\"\n"))
'
  fi
  if [[ "$name" == v22 ]]; then
    if [[ -e "$KSRC/.git" ]] && git -C "$KSRC" rev-parse -q --verify kw-arm64-user >/dev/null 2>&1; then
      git -C "$KSRC" checkout -q -- .
      git -C "$KSRC" clean -qfd
      python3 /build/kw-v22-linux.py "$KSRC"
    else
      python3 -c '
from pathlib import Path
p = Path("/v22/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v22-linux.py \"$ksrc\"\n"))
'
    fi
  fi
  if [[ "$name" == v23 ]]; then
    if [[ -e "$KSRC/.git" ]] && git -C "$KSRC" rev-parse -q --verify kw-arm64-user >/dev/null 2>&1; then
      git -C "$KSRC" checkout -q -- .
      git -C "$KSRC" clean -qfd
      python3 /build/kw-v23-linux.py "$KSRC"
    else
      python3 -c '
from pathlib import Path
p = Path("/v23/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v23-linux.py \"$ksrc\"\n"))
'
    fi
  fi
  if [[ "$name" == v24 ]]; then
    if [[ -e "$KSRC/.git" ]] && git -C "$KSRC" rev-parse -q --verify kw-arm64-user >/dev/null 2>&1; then
      git -C "$KSRC" checkout -q -- .
      git -C "$KSRC" clean -qfd
      python3 /build/kw-v24-linux.py "$KSRC"
    else
      python3 -c '
from pathlib import Path
p = Path("/v24/kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + "\t\tpython3 /build/kw-v24-linux.py \"$ksrc\"\n"))
'
    fi
  fi
  if [[ "$name" == v26 ]]; then zig test kw-v26-opt-test.zig; fi
  if [[ "$name" == v27 && "${KW_SKIP_TESTS:-0}" != 1 ]]; then
    zig test kw-v26-opt-test.zig
    zig test kw-v27-policy-test.zig
    zig test kw-v27-codegen-test.zig
  fi
  if [[ "$name" == v29 && "${KW_SKIP_TESTS:-0}" != 1 ]]; then
    zig test kw-v26-opt-test.zig
    zig test kw-v27-policy-test.zig
    zig test kw-v27-codegen-test.zig
    zig test kw-v29-mem-test.zig
    zig test kw-v29-dispatch-test.zig
    zig test kw-v29-objc-fp-test.zig
  fi
  if [[ "$name" == v30 && "${KW_SKIP_TESTS:-0}" != 1 ]]; then
    zig test kw-v26-opt-test.zig
    zig test kw-v27-policy-test.zig
    zig test kw-v27-codegen-test.zig
    zig test kw-v29-mem-test.zig
    zig test kw-v29-dispatch-test.zig
    zig test kw-v29-objc-fp-test.zig
    zig test kw-v30-opt-test.zig
    zig test kw-v30-objc-preopt-test.zig
  fi
  if [[ "$name" == v31 && "${KW_SKIP_TESTS:-0}" != 1 ]]; then
    zig test kw-v26-opt-test.zig
    zig test kw-v27-policy-test.zig
    zig test kw-v27-codegen-test.zig
    zig test kw-v29-mem-test.zig
    zig test kw-v29-dispatch-test.zig
    zig test kw-v29-objc-fp-test.zig
    zig test kw-v30-opt-test.zig
    zig test kw-v30-objc-preopt-test.zig
    if [[ -f kw-v31-opt-test.zig ]]; then zig test kw-v31-opt-test.zig; fi
  fi
  if [[ "$name" == v25 || "$name" == v26 || "$name" == v26stats || "$name" == v27 || "$name" == v27stats || "$name" == v29 || "$name" == v29stats || "$name" == v30 || "$name" == v30stats || "$name" == v31 ]]; then
    linux_patch=/build/kw-v25-linux.py
    if [[ ( "$name" == v26 || "$name" == v26stats ) && -f /build/kw-v26-linux.py ]]; then linux_patch=/build/kw-v26-linux.py; fi
    if [[ ( "$name" == v27 || "$name" == v27stats ) && -f /build/kw-v27-linux.py ]]; then linux_patch=/build/kw-v27-linux.py; fi
    if [[ ( "$name" == v29 || "$name" == v29stats ) && -f /build/kw-v29-linux.py ]]; then linux_patch=/build/kw-v29-linux.py; fi
    if [[ ( "$name" == v30 || "$name" == v30stats || "$name" == v31 ) && -f /build/kw-v30-linux.py ]]; then linux_patch=/build/kw-v30-linux.py; fi
    if [[ -e "$KSRC/.git" ]] && git -C "$KSRC" rev-parse -q --verify kw-arm64-user >/dev/null 2>&1; then
      git -C "$KSRC" checkout -q -- .
      git -C "$KSRC" clean -qfd
      python3 "$linux_patch" "$KSRC"
    else
      python3 -c '
from pathlib import Path
import sys
p = Path("kernel/build.sh")
s = p.read_text()
m = "\t\tgit -C \"$ksrc\" checkout -q -b kw-arm64-user\n"
assert s.count(m) == 1
p.write_text(s.replace(m, m + f"\t\tpython3 {sys.argv[1]} \"$ksrc\"\n"))
' "$linux_patch"
    fi
  fi
  # The instruction-only variants keep the kernel ABI and the CPU object size.
  # cache enlarges KW_CPU_SIZE to 22 MiB so kernel/build.sh runs from /cache.
  case "$name" in retain|moves|history|pairs|runs|span|slide|slidestats|xlate|xstats|broadcast|bstats|heat|fold|cohere|stack|near|remap|spare|guard) cd /build;; esac
  wasm_opt_bin=/build/vendor/toolchain/binaryen/bin/wasm-opt
  if [[ ( "$name" == v29 || "$name" == v29stats || "$name" == v30 || "$name" == v30stats || "$name" == v31 ) && -x /build/vendor/toolchain/binaryen-134a/bin/wasm-opt ]]; then
    wasm_opt_bin=/build/vendor/toolchain/binaryen-134a/bin/wasm-opt
  fi
  WASM_OPT="$wasm_opt_bin" KWEMU_SMP="$prefix/lib/libkwemu.a" bash kernel/build.sh smp
  cp /build/vendor/build/kernel-smp/vmlinux32.wasm "/build/$name.wasm"
  sha256sum "/build/$name.wasm"
  if [[ ( "$name" == v26 || "$name" == v26stats || "$name" == v27 || "$name" == v27stats || "$name" == v29 || "$name" == v29stats || "$name" == v30 || "$name" == v30stats || "$name" == v31 ) && -f "$prefix/bin/jit-emitter.wasm" ]]; then
    "$wasm_opt_bin" --enable-memory64 --enable-bulk-memory --enable-sign-ext \
      --enable-nontrapping-float-to-int --enable-mutable-globals --enable-threads --enable-simd \
      --memory64-lowering --table64-lowering -O2 "$prefix/bin/jit-emitter.wasm" -o "/build/jit-emitter-$name.wasm"
    cp "/build/jit-emitter-$name.wasm" /build/jit-emitter.wasm
    sha256sum "/build/jit-emitter-$name.wasm"
  fi
done
BUILD
for name in $variants; do
  file=engine-$name.wasm
  docker cp "$container:/build/$name.wasm" "$file"
  shasum -a 256 "$file"|cut -d' ' -f1 >"$file.sha256"
  if [[ "$name" == v26 || "$name" == v26stats || "$name" == v27 || "$name" == v27stats || "$name" == v29 || "$name" == v29stats || "$name" == v30 || "$name" == v30stats || "$name" == v31 ]] && docker exec "$container" test -f "/build/jit-emitter-$name.wasm"; then
    docker cp "$container:/build/jit-emitter-$name.wasm" "jit-emitter-$name.wasm"
    shasum -a 256 "jit-emitter-$name.wasm"|cut -d' ' -f1 >"jit-emitter-$name.wasm.sha256"
    if [[ "$name" == v26 || "$name" == v27 || "$name" == v29 || "$name" == v30 || "$name" == v31 ]]; then
      cp "jit-emitter-$name.wasm" jit-emitter.wasm
      cp "jit-emitter-$name.wasm.sha256" jit-emitter.wasm.sha256
    fi
  fi
  if [[ "${KW_HARNESS:-0}" == 1 && ( "$name" == base || "$name" == runs || "$name" == span || "$name" == slide || "$name" == xlate || "$name" == base262 || "$name" == heat || "$name" == fold || "$name" == stack || "$name" == near || "$name" == remap || "$name" == spare || "$name" == guard || "$name" == v18 || "$name" == v19 || "$name" == v20 || "$name" == v21 || "$name" == v22 || "$name" == v23 || "$name" == v24 || "$name" == v25 || "$name" == v26 || "$name" == v27 || "$name" == v29 || "$name" == v30 || "$name" == v31 ) ]]; then
    directory="tmp/harness-$name"
    mkdir -p "$directory"
    core="$container:/build/vendor/build/core-$name"
    docker cp "$core/bin/kwemu-harness.wasm" "$directory/interpreter.wasm"
    docker cp "$core/bin/kwemu-harness-jit.wasm" "$directory/jit.wasm"
    if [[ "$name" == v18 || "$name" == v19 || "$name" == v20 || "$name" == v21 || "$name" == v22 || "$name" == v23 || "$name" == v24 || "$name" == v25 || "$name" == v26 || "$name" == v27 || "$name" == v29 || "$name" == v30 || "$name" == v31 ]]; then
      for bench in bench kbench; do
        docker cp "$core/guest/a64/$bench.elf" "$directory/$bench.elf"
      done
    fi
    if [[ "$name" == base262 && "${KW_FOLD:-0}" == 1 ]]; then
      docker exec "$container" clang-22 -nostdlib -static -fuse-ld=lld-22 -Wl,-z,max-page-size=4096 -o compare.elf kw-compare.S
      test "$(docker exec "$container" ./compare.elf)" = 116391936
      docker cp "$container:/build/compare.elf" "$directory/compare.elf"
      cp tmp/harness-base/{bench,kbench,stack}.elf "$directory/"
    fi
    if [[ "$name" == near || ( "$name" == fold && "${KW_NEAR:-0}" == 1 ) ]]; then
      if [[ "$name" == fold ]]; then docker exec "$container" bash kw-near.sh;fi
      for test in neighbors departing; do docker cp "$container:/build/$test.elf" "$directory/"; done
    fi
    if [[ "$name" == remap || "$name" == spare || "$name" == guard || ( "$name" == fold && "${KW_REMAP:-0}" == 1 ) ]]; then
      if [[ "$name" == fold ]]; then docker exec "$container" bash kw-dispatch.sh;fi
      for test in dispatch8 dispatch64 dispatch1024 colliding separate isolatedConflict isolatedSeparate; do docker cp "$container:/build/$test.elf" "$directory/"; done
    fi
    if [[ "$name" == stack || "$name" == near || "$name" == remap || "$name" == spare || "$name" == guard || ( "$name" == fold && ( "${KW_STACK:-0}" == 1 || "${KW_NEAR:-0}" == 1 || "${KW_REMAP:-0}" == 1 ) ) ]]; then
      cp tmp/harness-base262/{bench,kbench,stack,compare}.elf "$directory/"
    fi
    if [[ "$name" == base ]]; then
      docker exec "$container" clang-22 -nostdlib -static -fuse-ld=lld-22 -Wl,-z,max-page-size=4096 -o stack.elf kw-stack.S
      test "$(docker exec "$container" ./stack.elf)" = 57671680
      docker cp "$container:/build/stack.elf" "$directory/stack.elf"
      docker exec "$container" bash kw-pages.sh
      for test in pages128 pages1024 pages3072; do docker cp "$container:/build/$test.elf" "$directory/"; done
      docker exec "$container" bash kw-window.sh
      for test in still window stream; do docker cp "$container:/build/$test.elf" "$directory/"; done
      for bench in bench kbench; do
        docker cp "$core/guest/a64/$bench.elf" "$directory/$bench.elf"
      done
    fi
  fi
  budget=65536
  if [[ "$name" == base262 || "$name" == heat || "$name" == fold || "$name" == cohere || "$name" == cache || "$name" == v3isa || "$name" == v4 || "$name" == v5 || "$name" == v6 || "$name" == v7 || "$name" == v8 || "$name" == v9 || "$name" == v10 || "$name" == v11 || "$name" == v12 || "$name" == v13 || "$name" == v14 || "$name" == v15 || "$name" == v16 || "$name" == v17 || "$name" == v18 || "$name" == v19 || "$name" == v20 || "$name" == v21 || "$name" == v22 || "$name" == v23 || "$name" == v24 || "$name" == v25 || "$name" == v26 || "$name" == v26stats || "$name" == v27 || "$name" == v27stats || "$name" == v29 || "$name" == v29stats || "$name" == v30 || "$name" == v30stats || "$name" == v31 || "$name" == slim || "$name" == stack || "$name" == near || "$name" == remap || "$name" == spare || "$name" == guard ]]; then budget=262144;fi
  if [[ "$name" == v26 || "$name" == v27 || "$name" == v29 || "$name" == v30 || "$name" == v31 ]]; then
    # The standalone engine can be built before the app bundle knows the new version.
    node --input-type=module -e '
      import {readFileSync} from "node:fs";
      const m = await WebAssembly.compile(readFileSync(process.argv[1]));
      if (WebAssembly.Module.imports(m).length !== 80 || WebAssembly.Module.exports(m).length !== 20)
        throw Error("Unexpected engine ABI: " + WebAssembly.Module.imports(m).length + "/" + WebAssembly.Module.exports(m).length);
    ' "$file"
  elif [[ "$name" == v30stats ]]; then
    node --input-type=module -e '
      import {readFileSync} from "node:fs";
      const m = await WebAssembly.compile(readFileSync(process.argv[1]));
      if (WebAssembly.Module.imports(m).length !== 80 || WebAssembly.Module.exports(m).length !== 20)
        throw Error("Unexpected v30stats engine ABI: " + WebAssembly.Module.imports(m).length + "/" + WebAssembly.Module.exports(m).length);
    ' "$file"
  elif [[ "$name" == v26stats || "$name" == v27stats || "$name" == v29stats ]]; then
    node --input-type=module -e '
      import {readFileSync} from "node:fs";
      const m = await WebAssembly.compile(readFileSync(process.argv[1]));
      if (WebAssembly.Module.imports(m).length !== 80)
        throw Error("Unexpected stats engine imports: " + WebAssembly.Module.imports(m).length);
    ' "$file"
  elif [[ "$name" == reasons && ! -f tmp/ios-stages.json ]]; then
    # A standalone CPU build has no private guest component map.
    node --input-type=module -e '
      import {readFileSync} from "node:fs";
      const kernel=await WebAssembly.compile(readFileSync(process.argv[1]));
      if(!WebAssembly.Module.exports(kernel).some(e=>e.name==="tp_dispatch"&&e.kind==="global"))
        throw Error("Missing scheduling trace");
    ' "$file"
  elif [[ "$name" == reasons ]]; then
    LAB_ACTIVITY=1 LAB_LIBRARIES=1 LAB_LEADERS=1 LAB_TIMELINE=1 LAB_TELEMETRY=1 LAB_ENGINE="$name" LAB_JIT_BUDGET=262144 node --input-type=module -e 'import {bundle} from "./server.mjs";await bundle()'
  elif [[ "$name" == sched || "$name" == near-sched ]]; then
    LAB_TIMELINE=1 LAB_TELEMETRY=1 LAB_ENGINE="$name" LAB_JIT_BUDGET=262144 node --input-type=module -e 'import {bundle} from "./server.mjs";await bundle()'
  else
    LAB_TELEMETRY=1 LAB_ENGINE="$name" LAB_JIT_BUDGET="$budget" node --input-type=module -e 'import {bundle} from "./server.mjs";await bundle()'
  fi
done
