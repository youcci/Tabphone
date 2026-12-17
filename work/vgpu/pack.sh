set -eu
/opt/homebrew/opt/llvm/bin/clang -target aarch64-linux-gnu -O2 -Wall -Werror -fno-stack-protector -ffreestanding -fno-builtin -nostdlib -static -fuse-ld=lld -Wl,-s virtual-metal/link.c -o vgpu/build/metal-link
bash vgpu/payload.sh metal-link
