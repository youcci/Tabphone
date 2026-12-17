#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
# Run only in a dedicated Linux ARM64 build directory with a clean copy of
# the pinned unkernel sources. Nothing here opens a phone disk.
set -euo pipefail
export PATH="/usr/lib/llvm-22/bin:$PATH"
test -f kernel/build.sh
test "$(uname -s)-$(uname -m)" = Linux-aarch64
mkdir -p vendor/src vendor/build vendor/toolchain/bin
if ! test -x vendor/toolchain/zig/zig; then
  curl -fsSL --retry 3 https://ziglang.org/download/0.16.0/zig-aarch64-linux-0.16.0.tar.xz -o vendor/build/zig.tar.xz
  echo 'ea4b09bfb22ec6f6c6ceac57ab63efb6b46e17ab08d21f69f3a48b38e1534f17  vendor/build/zig.tar.xz' | sha256sum -c -
  mkdir -p vendor/toolchain/zig
  tar -xJf vendor/build/zig.tar.xz -C vendor/toolchain/zig --strip-components=1
fi
test "$(vendor/toolchain/zig/zig version)" = '0.16.0'
bash kernel/build.sh binaryen
# Build only the Wasm linker, using the system's LLVM 22 libraries. Apply
# exactly the pinned unkernel linker series in a separate source directory.
src=vendor/src/llvm22
dir=vendor/build/standalone
commit=ca7933e47d3a3451d81e72ac174dcb5aa28b59d1
if [ ! -e "$src/.git" ]; then
  git init -q "$src"
  git -C "$src" remote add origin https://github.com/llvm/llvm-project.git
  git -C "$src" config remote.origin.promisor true
  git -C "$src" config remote.origin.partialclonefilter blob:none
  git -C "$src" sparse-checkout init --cone
  git -C "$src" sparse-checkout set lld cmake
  git -C "$src" fetch -q --depth=1 --filter=blob:none origin "$commit"
  git -C "$src" checkout -q --detach FETCH_HEAD
fi
if [ "$(git -C "$src" rev-parse HEAD)" = "$commit" ]; then
  git -C "$src" -c user.name=unkernel -c user.email=unkernel@localhost am "$PWD"/kernel/patches/llvm/*.patch
fi
test "$(git -C "$src" rev-parse HEAD~3)" = "$commit"
cmake -G Ninja -S "$src/lld" -B "$dir" -DLLVM_DIR=/usr/lib/llvm-22/lib/cmake/llvm \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_COMPILER=clang -DCMAKE_CXX_COMPILER=clang++ \
  -DLLVM_LINK_LLVM_DYLIB=ON -DLLVM_INCLUDE_TESTS=OFF -DLLVM_ENABLE_WERROR=OFF \
  -DCMAKE_CXX_FLAGS_RELEASE="-O1 -DNDEBUG"
ninja -C "$dir" -j"${JOBS:-3}" lldCommon lldWasm
cat > "$dir/wasm-driver.cpp" <<'DRIVER'
#include "lld/Common/Driver.h"
#include "llvm/Support/raw_ostream.h"
LLD_HAS_DRIVER(wasm)
int main(int argc, const char **argv) {
  return lld::lldMain({argv, static_cast<size_t>(argc)}, llvm::outs(), llvm::errs(),
                      {{lld::Wasm, &lld::wasm::link}}).retCode;
}
DRIVER
clang++ $(llvm-config --cxxflags) -I"$src/lld/include" -I"$dir/include" "$dir/wasm-driver.cpp" \
  -L"$dir/lib" -llldWasm -llldCommon $(llvm-config --link-shared --ldflags --libs --system-libs) \
  -lz -lzstd -o vendor/toolchain/bin/wasm-ld
for t in clang llvm-ar llvm-nm llvm-objcopy llvm-objdump llvm-ranlib llvm-readelf llvm-strip; do
  ln -sf "$(command -v "$t")" "vendor/toolchain/bin/$t"
done
vendor/toolchain/bin/wasm-ld --version
