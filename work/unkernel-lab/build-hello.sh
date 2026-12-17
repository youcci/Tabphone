#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p tmp
dir="$(mktemp -d "$PWD/tmp/hello.XXXXXXXX")"
trap 'rm -rf "$dir"' EXIT
app="$dir/Payload/Hello.app"
mkdir -p "$app"
xcrun --sdk iphoneos clang -target arm64-apple-ios16.0 -fobjc-arc -Os \
    -framework Foundation -framework UIKit -framework QuartzCore \
    -Wl,-adhoc_codesign hello.m -o "$app/Hello"
python3 - "$app" <<'PY'
import plistlib, sys, zipfile
from pathlib import Path
app = Path(sys.argv[1])
config = {"UISceneConfigurationName": "Main", "UISceneDelegateClassName": "Scene"}
info = dict(CFBundleName="Hello", CFBundleDisplayName="Hello", CFBundleExecutable="Hello",
    CFBundleIdentifier="dev.tabphone.hello", CFBundleVersion="1", CFBundleShortVersionString="1.0",
    CFBundlePackageType="APPL", CFBundleInfoDictionaryVersion="6.0", MinimumOSVersion="16.0",
    CFBundleSupportedPlatforms=["iPhoneOS"], UIDeviceFamily=[1], LSRequiresIPhoneOS=True,
    UILaunchScreen={}, UISupportedInterfaceOrientations=["UIInterfaceOrientationPortrait"],
    UIApplicationSceneManifest={"UIApplicationSupportsMultipleScenes":False,
        "UISceneConfigurations":{"UIWindowSceneSessionRoleApplication":[config]}})
(app/"Info.plist").write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
PY
codesign --force --sign - --timestamp=none "$app"
codesign --verify "$app"
(cd "$dir" && /usr/bin/zip -qr TabphoneHello.ipa Payload)
mv "$dir/TabphoneHello.ipa" tmp/TabphoneHello.ipa
echo "Built tmp/TabphoneHello.ipa"
