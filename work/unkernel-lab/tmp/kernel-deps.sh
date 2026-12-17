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
(
  cd "$llvm"
  git init -q
  git remote add origin https://github.com/llvm/llvm-project.git
  git config remote.origin.promisor true
  git config remote.origin.partialclonefilter blob:none
  git sparse-checkout init --cone
  git sparse-checkout set lld cmake
  git fetch -q --depth=1 --filter=blob:none origin ca7933e47d3a3451d81e72ac174dcb5aa28b59d1
  git checkout -q --detach FETCH_HEAD
  test "$(git rev-parse HEAD)" = ca7933e47d3a3451d81e72ac174dcb5aa28b59d1
) >/tmp/llvm.log 2>&1
wait "$p"
