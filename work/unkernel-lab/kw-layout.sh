#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
# Run in the isolated build container on the same linked baseline as base.wasm.
# Use the pinned kernel lowering passes. Fence off code used on cache misses
# so Binaryen cannot fold the decoder and compiler into the ARM64 run loop.
set -euo pipefail
src=${1:?linked kernel required}
dest=${2:?destination required}
case "$dest" in
  compact) flags=();;
  split) flags=('--no-inline=*a64.opexec.runOps');;
  *) echo 'Unknown code layout' >&2; exit 1;;
esac
export BINARYEN_CORES="${BINARYEN_CORES:-3}"
/build/vendor/toolchain/binaryen/bin/wasm-opt "$src" -g --memory64-lowering --table64-lowering \
  '--no-inline=*Blocks.decode' '--no-inline=*lookupSlow*' '--no-inline=*jitcore*' \
  '--no-inline=*resetNursery' '--no-inline=*kw_run' "${flags[@]}" -O2 -o "/build/$dest.wasm"
sha256sum "/build/$dest.wasm"
