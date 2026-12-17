set -eu
git -C Vetro diff --check
node app/build.mjs ../ca/rebuilt.html
cmp ca/rebuilt.html Tabphone.html
cmp Vetro/crates/vetro-jit/src/translate.rs cadence2/final.rs
grep -q '142 passed; 0 failed' ca/retest.log
grep -q 'Control Center backdrop verified' ca/recheck.log
grep -q "Early WebGPU backdrop and material verified" ca/recheck.log
grep -q "Verified pre-composition glass" ca/glass2.log
grep -q "QuartzCore and vImage GPU check" ca/blend.log
grep -q 'backdrop":"[1-9]' ca/home.log
grep -q 'backdrop":"[1-9]' ca/clock.log
grep -q 'pass 49' ca/js.log
grep -q 'fail 0' ca/js.log
grep -q 'Live GPU device loss recovered with Canvas' ca/legacy.log
grep -q 'Verified RGBA' ca/display-check.log
grep -q 'layout, touch mapping, saved display and cold boot controls passed' ca/layout.log
grep -q '^Frame received WebGPU' ca/recheck.log
grep -q 'Verified live backdrop colors' ca/glass2.log
grep -q 'Home Screen glass switched off and on' ca/recheck.log
grep -q 'Live GPU device loss recovered with Canvas' ca/recheck.log
grep -q 'closed, unchanged disks, one local request' ca/home.log
grep -q 'closed, unchanged disks, one local request' ca/clock.log
for name in home clock preferences; do
  grep -q 'closed, unchanged disks, one local request' ca/$name.log
  grep -q '"earlyBackdrop":"1".*"materialShapes":"12"' ca/$name.log
done
test -s lens/live-second.png
test -s ca/home-settled.png
test -s ca/home-home.png
test -s ca/clock-app.png
./make-source.sh
git -C Vetro apply --check --reverse ../release/Tabphone/changes.patch
if [[ "${1:-}" != --publish ]]; then exit; fi
cp ca/preferences-settled.png ../outputs/Tabphone-ControlCenter-Settings.png
chmod 600 ../outputs/Tabphone-ControlCenter-Settings.png
cp ca/clock-app.png ../outputs/Tabphone-Clock.png
cp ca/home-home.png ../outputs/Tabphone-Home.png
cp lens/live-second.png ../outputs/Tabphone-Page2.png
cp ca/home-settled.png ../outputs/Tabphone-ControlCenter.png
cp ca/clock-settled.png ../outputs/Tabphone-ControlCenter-Clock.png
chmod 600 ../outputs/Tabphone-{Page2,ControlCenter,ControlCenter-Clock}.png
chmod 600 ../outputs/Tabphone-{Home,Clock}.png
cp ca/performance.md ../outputs/Tabphone-performance.md
chmod 644 ../outputs/Tabphone-performance.md
zsh deliver.sh
zsh ca/verify.sh
folder=$(TMPDIR="$PWD/geometry" "../outputs/Open Tabphone.command" --check)
cmp "$folder/Tabphone.tps" checkpoints/NativeDisplay.tps
for f in Image rootfs.img data.img;do test -r "$folder/$f";done
echo "Packaged launcher checks passed"
