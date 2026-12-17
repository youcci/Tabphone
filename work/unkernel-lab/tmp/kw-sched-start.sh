set -o pipefail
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
export PATH=/usr/lib/llvm-22/bin:/build/vendor/toolchain/zig:/build/vendor/toolchain/node/bin:$PATH
export LINUX_REPO=https://github.com/gregkh/linux.git KW_EXTRA_CONFIG=android.config JOBS=5
bash prepare-deps.sh &
prepare=$!
bash kw-toolchain.sh
wait "$prepare"
python3 kw-fold.py /fold
cd /fold
zig build -j4 -Dkwemu-jit=true -Dkwemu-jit-threshold=262144 -Dkwemu-atomics=true -Dkwemu-stats=false --prefix /build/vendor/build/core-fold
cd /build
export KSRC=/build/vendor/src/linux-wasm-kernel KW_BUILD=/build/vendor/build
KWEMU_SMP=/build/vendor/build/core-fold/lib/libkwemu.a bash kernel/build.sh smp
cp /build/vendor/build/kernel-smp/vmlinux32.wasm /build/fold.wasm
sha256sum /build/fold.wasm
