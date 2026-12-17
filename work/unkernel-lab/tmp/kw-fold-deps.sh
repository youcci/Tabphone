#!/bin/bash
set -euo pipefail
mkdir -p vendor/src
linux=vendor/src/linux-wasm-kernel
llvm=vendor/src/llvm22
mkdir -p "$linux" "$llvm"
(
  cd "$linux"
  git init -q
  git fetch -q --depth=1 https://github.com/gregkh/linux.git 7595a62d45ee1a2297eafa5f2ef5d0a45142d84d
  git checkout -q --detach FETCH_HEAD
  test "$(git rev-parse HEAD)" = 7595a62d45ee1a2297eafa5f2ef5d0a45142d84d
) >/tmp/linux.log 2>&1 &
p=$!
wait "$p"
