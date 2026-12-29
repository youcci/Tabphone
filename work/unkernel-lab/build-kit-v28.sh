#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Build Tabphone v28 guest Metal kit (device-v28.tar):
#   - reims-vgpu guest bundle patched with v28-reims.py (Carryseed patch 0050
#     whole-row texture memcpy + iDroid #4797 idle queue buffer reclamation)
#   - v8 metal-link (ROW_READS + COMPLETIONS + MAPPED_IO + DIRECT_RAM)
#   - metalprobe
# Leaves work/virtual-metal/vendor/reims, work/virtual-metal/build/device.tar,
# and work/unkernel-lab/device-v8.tar untouched.
set -euo pipefail
cd "$(dirname "$0")"

VM_DIR="$PWD/../virtual-metal"
RVG_SRC="$VM_DIR/vendor/reims"
COMPAT="$VM_DIR/vendor/compat"
OUT_TAR="${KIT_OUT:-$PWD/device-v28.tar}"

WORK=$(mktemp -d "$PWD/tmp/kit-v28.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$WORK/reims/guest" "$WORK/reims/crates/reims-vgpu-graphics" "$WORK/bundle/obj"
cp -Rp "$RVG_SRC/guest/bundle" "$WORK/reims/guest/"
cp -Rp "$RVG_SRC/guest/kext" "$WORK/reims/guest/"
cp -Rp "$RVG_SRC/crates/reims-vgpu-graphics/include" "$WORK/reims/crates/reims-vgpu-graphics/"

python3 "$PWD/v28-reims.py" "$WORK/reims"

export CLANG_MODULE_CACHE_PATH="$WORK/modules"
SRC="$WORK/reims/guest/bundle"
OBJ="$WORK/bundle/obj"
SDK=$(xcrun --sdk iphoneos --show-sdk-path)
MIN="${IOS_MIN:-27.0}"
JOBS="${JOBS:-10}"

COMMON="-arch arm64e -isysroot $SDK -miphoneos-version-min=$MIN -std=c++17 -Os -Wall -Wextra -Werror \
  -Wno-unused-parameter -I $COMPAT -I $SRC/src -I $WORK/reims/crates/reims-vgpu-graphics/include"
OBJC="-fobjc-arc -Wno-unguarded-availability-new -Wno-deprecated-declarations \
  -Wno-objc-protocol-method-implementation -include $COMPAT/RgfxIOSPrefix.h \
  -Wno-protocol -Wno-incomplete-implementation -Wno-objc-protocol-property-synthesis"
CORE="RgfxObjectModel RgfxCaps RgfxRingWriter RgfxSerializer RgfxEncoder RgfxWireLayout RgfxRegion
  RgfxReplyReader RgfxLibraryKey RgfxCompletionThread RgfxFunctionConstants RgfxBinaryArchiveFile
  RgfxAirArguments RgfxKnownPipelines RgfxSlabs RgfxIcbSlotTable RgfxLibraryStream
  RgfxMetallibWriter RgfxGLLowering RgfxClMode RgfxLog RgfxFilePages RgfxMemoryShadow RgfxFiles
  RgfxVideoDriver RgfxVideoH264 RgfxVideoH265"

compile() {
  local src=$1 extra=$2 name
  name=$(basename "${src%.*}")
  # shellcheck disable=SC2086
  if xcrun clang++ $COMMON $extra -ferror-limit=0 -c "$src" -o "$OBJ/$name.o" > "$OBJ/$name.log" 2>&1; then
    echo "ok $name"
  else
    echo "FAIL $name $(grep -c ' error: ' "$OBJ/$name.log" || true)"
  fi
}

: > "$OBJ/status.txt"
running=0
for name in $CORE; do
  compile "$SRC/src/$name.cpp" "" >> "$OBJ/status.txt" &
  running=$((running + 1))
  [ "$running" -lt "$JOBS" ] || { wait; running=0; }
done
for src in "$SRC"/src/*.mm; do
  compile "$src" "$OBJC" >> "$OBJ/status.txt" &
  running=$((running + 1))
  [ "$running" -lt "$JOBS" ] || { wait; running=0; }
done
wait
if grep -q '^FAIL' "$OBJ/status.txt"; then
  grep '^FAIL' "$OBJ/status.txt" >&2
  for f in "$OBJ"/*.log; do
    if grep -q ' error: ' "$f"; then
      echo "=== $f ===" >&2
      cat "$f" >&2
    fi
  done
  exit 1
fi
echo "compiled reims-vgpu v28: $(grep -c '^ok' "$OBJ/status.txt") ok"

B="$WORK/bundle/reims-graphics.bundle"
mkdir -p "$B"
xcrun clang++ -arch arm64e -isysroot "$SDK" -miphoneos-version-min="$MIN" -fobjc-arc \
  -Wl,-objc_stubs_small -bundle -undefined dynamic_lookup \
  -framework Metal -framework Foundation -framework IOKit -framework IOSurface \
  -F "$COMPAT" -framework IOGPU "$OBJ"/*.o -o "$B/reims-graphics"
WIRE=$(sed -n 's/^#define RGFX_VERSION \([0-9][0-9]*\)$/\1/p' \
  "$WORK/reims/crates/reims-vgpu-graphics/include/reims_graphics_wire.h")
sed -e 's/MacOSX/iPhoneOS/' "$SRC/Info.plist" > "$B/Info.plist"
: > "$B/wire-version-$WIRE"
codesign --force --sign - "$B"

"${LINUX_CLANG:-/opt/homebrew/opt/llvm/bin/clang}" -target aarch64-linux-gnu -O2 -Wall -Werror \
  -DTABPHONE_ROW_READS=1 -DTABPHONE_COMPLETIONS=1 -DTABPHONE_MAPPED_IO=1 -DTABPHONE_DIRECT_RAM=1 \
  -I"$PWD" -fno-stack-protector -ffreestanding -fno-builtin -nostdlib -static \
  -fuse-ld=lld -Wl,-s "$VM_DIR/link.c" -o "$WORK/metal-link"

xcrun --sdk iphoneos clang -arch arm64e -miphoneos-version-min="$MIN" -Os -fobjc-arc \
  -framework Foundation -framework Metal -framework IOSurface -Wl,-objc_stubs_small \
  "$VM_DIR/probe.m" -o "$WORK/metalprobe"
codesign --force --sign - "$WORK/metalprobe"

python3 - "$WORK" "$OUT_TAR" <<'PY'
import pathlib, sys, tarfile
base = pathlib.Path(sys.argv[1])
out_tar = pathlib.Path(sys.argv[2])
with tarfile.open(out_tar, 'w', format=tarfile.USTAR_FORMAT) as tar:
    for f in sorted([base / 'metal-link', base / 'metalprobe', *(base / 'bundle/reims-graphics.bundle').rglob('*')]):
        if not f.is_file():
            continue
        item = tarfile.TarInfo(f.relative_to(base).as_posix())
        item.mode = 0o755 if f.name in ['metal-link', 'metalprobe', 'reims-graphics'] else 0o644
        item.size = f.stat().st_size
        with f.open('rb') as data:
            tar.addfile(item, data)
PY

shasum -a 256 "$OUT_TAR" > "${OUT_TAR}.sha256"
echo "Built $OUT_TAR ($(stat -f%z "$OUT_TAR") bytes, wire $WIRE): $(cat "${OUT_TAR}.sha256")"
