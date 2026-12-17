#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Adapted from Carryseed scripts/build-gpu.sh. Xcode + LLVM/lld, build only.
set -eu
cd "$(dirname "$0")"
mkdir -p build
RVG=vendor/reims
GPU_OUT=$(mktemp -d "build/work.XXXXXX")
export CLANG_MODULE_CACHE_PATH="$GPU_OUT/modules"
build_bundle() {
    local SRC=$RVG/guest/bundle OUT=$GPU_OUT/bundle COMPAT=vendor/compat
    local SDK MIN=${IOS_MIN:-27.0} JOBS=${JOBS:-10} OBJ=$GPU_OUT/bundle/obj
    SDK=$(xcrun --sdk iphoneos --show-sdk-path)
    mkdir -p "$OBJ"
    local COMMON="-arch arm64e -isysroot $SDK -miphoneos-version-min=$MIN -std=c++17 -Os -Wall -Wextra -Werror \
      -Wno-unused-parameter -I $COMPAT -I $SRC/src -I $RVG/crates/reims-vgpu-graphics/include"
    local OBJC="-fobjc-arc -Wno-unguarded-availability-new -Wno-deprecated-declarations \
      -Wno-objc-protocol-method-implementation -include $COMPAT/RgfxIOSPrefix.h \
      -Wno-protocol -Wno-incomplete-implementation -Wno-objc-protocol-property-synthesis"
    local CORE="RgfxObjectModel RgfxCaps RgfxRingWriter RgfxSerializer RgfxEncoder RgfxWireLayout RgfxRegion
      RgfxReplyReader RgfxLibraryKey RgfxCompletionThread RgfxFunctionConstants RgfxBinaryArchiveFile
      RgfxAirArguments RgfxKnownPipelines RgfxSlabs RgfxIcbSlotTable RgfxLibraryStream
      RgfxMetallibWriter RgfxGLLowering RgfxClMode RgfxLog RgfxFilePages RgfxMemoryShadow RgfxFiles
      RgfxVideoDriver RgfxVideoH264 RgfxVideoH265"
    compile() { # source, extra flags
        local src=$1 name
        name=$(basename "${src%.*}")
        # shellcheck disable=SC2086
        if xcrun clang++ $COMMON $2 -ferror-limit=0 -c "$src" -o "$OBJ/$name.o" > "$OBJ/$name.log" 2>&1; then
            echo "ok $name"
        else
            echo "FAIL $name $(grep -c ' error: ' "$OBJ/$name.log")"
        fi
    }
    : > "$OBJ/status.txt"
    local running=0 name src
    for name in $CORE; do
        compile "$SRC/src/$name.cpp" "" >> "$OBJ/status.txt" &
        running=$((running + 1)); [ "$running" -lt "$JOBS" ] || { wait; running=0; }
    done
    for src in "$SRC"/src/*.mm; do
        compile "$src" "$OBJC" >> "$OBJ/status.txt" &
        running=$((running + 1)); [ "$running" -lt "$JOBS" ] || { wait; running=0; }
    done
    wait
    sort "$OBJ/status.txt" | grep FAIL || true
    echo "compiled: $(grep -c '^ok' "$OBJ/status.txt") ok, $(grep -c '^FAIL' "$OBJ/status.txt" || true) failed (logs in $OBJ)"
    ! grep -q '^FAIL' "$OBJ/status.txt" || exit 1

    # IOGPU, private (no SDK has it): the device class's superclass is a link-time
    # dependency, bound two-level so dyld loads IOGPU with the bundle; compat's stub names it.
    local B=$OUT/reims-graphics.bundle WIRE
    mkdir -p "$B"
    xcrun clang++ -arch arm64e -isysroot "$SDK" -miphoneos-version-min="$MIN" -fobjc-arc \
        -Wl,-objc_stubs_small -bundle -undefined dynamic_lookup \
        -framework Metal -framework Foundation -framework IOKit -framework IOSurface \
        -F "$COMPAT" -framework IOGPU "$OBJ"/*.o -o "$B/reims-graphics"
    WIRE=$(sed -n 's/^#define RGFX_VERSION \([0-9][0-9]*\)$/\1/p' \
        "$RVG/crates/reims-vgpu-graphics/include/reims_graphics_wire.h")
    # iOS bundles are flat: the plist and the executable side by side.
    sed -e 's/MacOSX/iPhoneOS/' "$SRC/Info.plist" > "$B/Info.plist"
    : > "$B/wire-version-$WIRE"
    codesign --force --sign - "$B"
    echo "built $B (wire $WIRE)"

}
build_bundle
"${LINUX_CLANG:-/opt/homebrew/opt/llvm/bin/clang}" -target aarch64-linux-gnu -O2 -Wall -Werror -fno-stack-protector -ffreestanding -fno-builtin -nostdlib -static -fuse-ld=lld -Wl,-s link.c -o "$GPU_OUT/metal-link"
dest=$GPU_OUT
xcrun --sdk iphoneos clang -arch arm64e -miphoneos-version-min=27.0 -Os -fobjc-arc -framework Foundation -framework Metal -framework IOSurface -Wl,-objc_stubs_small probe.m -o "$dest/metalprobe"
codesign --force --sign - "$dest/metalprobe"
python3 - "$GPU_OUT" <<'PYTHON'
import pathlib, sys, tarfile
base=pathlib.Path(sys.argv[1])
with tarfile.open('build/device.tar','w',format=tarfile.USTAR_FORMAT) as tar:
    for f in sorted([base/'metal-link',base/'metalprobe',*(base/'bundle/reims-graphics.bundle').rglob('*')]):
        if not f.is_file(): continue
        item=tarfile.TarInfo(f.relative_to(base).as_posix())
        item.mode=0o755 if f.name in ['metal-link','metalprobe','reims-graphics'] else 0o644
        item.size=f.stat().st_size
        with f.open('rb') as data: tar.addfile(item,data)
PYTHON
