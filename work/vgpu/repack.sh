set -eu
cd virtual-metal
GPU_OUT=build/work.xaFJCu
sed -n '/^"${LINUX_CLANG/,$p' build-guest.sh > "$GPU_OUT/update.sh"
source "$GPU_OUT/update.sh"
cd ..
node app/build.mjs
