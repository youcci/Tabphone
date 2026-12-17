#!/bin/bash
set -eu
dest=vgpu/build
xcrun --sdk iphoneos clang -arch arm64e -miphoneos-version-min=27.0 -Os -fobjc-arc -framework Foundation -framework Metal -Wl,-objc_stubs_small virtual-metal/probe.m -o "$dest/metalprobe"
codesign --force --sign - "$dest/metalprobe"
cp carryseed/gpu/record/adreno840.igdv "$dest/device.igdv"
cd "$dest"
COPYFILE_DISABLE=1 tar --format ustar -cf device.tar metalprobe device.igdv bundle/reims-graphics.bundle "$@"
