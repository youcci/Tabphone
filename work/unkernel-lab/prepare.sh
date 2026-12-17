#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
# Run after Tabphone itself is built. No firmware or VM image is accessed.
set -euo pipefail
cd "$(dirname "$0")"
bash astc/build.sh
rev=865724bf6140b5d5edeb31db6306db4a5afd8d74
if [[ ! -d vendor ]]; then
  git init -q vendor
  git -C vendor fetch --depth 1 https://github.com/Aditya1404Sal/unkernel.git "$rev"
  git -C vendor checkout --detach FETCH_HEAD
fi
test "$(git -C vendor rev-parse HEAD)" = "$rev"
git -C vendor diff --quiet HEAD -- js
mkdir -p tmp
if [[ ! -e android.wasm ]]; then
  curl -fsSL https://wasmdroid.dev/v10/_android/unkernel.wasm -o tmp/download
  echo '0433c03a3d55a6357aaedfffe247c34807026c90a97af46254509e02863c02cc  tmp/download' | shasum -a 256 -c -
  mv tmp/download android.wasm
fi
echo '0433c03a3d55a6357aaedfffe247c34807026c90a97af46254509e02863c02cc  android.wasm' | shasum -a 256 -c -
node -e 'const fs=require("fs"), mod=new WebAssembly.Module(fs.readFileSync("android.wasm")); fs.writeFileSync("tmp/initrd",new Uint8Array(WebAssembly.Module.customSections(mod,"unkernel.initrd")[0]))'
tar -xOf tmp/initrd kw/layer/usr/bin/kwbox >kwbox
echo '65d054279256faf45234ce28ad90742ae69d62ec191ff371076ead2b89c9647b  kwbox' | shasum -a 256 -c -
export ANDROID_NDK="${ANDROID_NDK:-$HOME/Library/Android/sdk/ndk/27.1.12297006}"
"$ANDROID_NDK/toolchains/llvm/prebuilt/darwin-x86_64/bin/aarch64-linux-android33-clang" -O2 -static ../carryseed/spikes/p0probe.c -o p0probe
xcrun -sdk iphoneos clang -arch arm64e -miphoneos-version-min=27.0 -O1 -fobjc-arc -framework Foundation -framework IOKit -lsqlite3 ../carryseed/tests/guest/foundation.m -o foundation
codesign -f -s - foundation
bash build-ikernel.sh
