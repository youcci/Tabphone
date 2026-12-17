#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p tmp
tar -xf ../virtual-metal/build/device.tar -C tmp
# kwemu implements the half storage/conversion instructions but lacks FEAT_FP16.
# Compile the original iOS client for the common subset, keep its shader inputs unchanged.
xcrun --sdk iphoneos clang -arch arm64e -miphoneos-version-min=27.0 -Os -Xclang -target-feature -Xclang -fullfp16 -fobjc-arc -framework Foundation -framework Metal -framework IOSurface -Wl,-objc_stubs_small ../virtual-metal/probe.m -o tmp/metalprobe
codesign --force --sign - tmp/metalprobe
COPYFILE_DISABLE=1 tar --format ustar -C tmp -cf kit.tar metalprobe metal-link bundle
