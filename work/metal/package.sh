#!/bin/zsh
set -eu
for f in front time settings; do
  grep -q 'closed, unchanged disks, one local request' metal/$f.log
  grep -q '"metal":"12","metalVariants":"4"' metal/$f.log
done
grep -q '"metalVariants":"9"' metal/time.log
grep -q '"profiles":\[true,true,true,true\]' metal/pixels.log
grep -q 'pass 52' metal/js.log
grep -q 'fail 0' metal/js.log
grep -q 'Verified live backdrop colors' metal/glass.log
grep -q 'Verified RGBA' metal/display-check.log
grep -q 'controls passed' metal/layout.log
zsh deliver.sh
cp metal/settings-settled.png ../outputs/Tabphone-ControlCenter-Settings.png
cp metal/front-settled.png ../outputs/Tabphone-ControlCenter.png
cp metal/time-settled.png ../outputs/Tabphone-ControlCenter-Clock.png
cp metal/front-home.png ../outputs/Tabphone-Home.png
cp metal/time-app.png ../outputs/Tabphone-Clock.png
cp metal/performance.md ../outputs/Tabphone-performance.md
zsh metal/verify.sh
