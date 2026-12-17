set -eu
git -C Vetro diff --check
node app/build.mjs ../capture/rebuilt.html
cmp capture/rebuilt.html Tabphone.html
cmp Vetro/crates/vetro-jit/src/translate.rs cadence2/final.rs
grep -q '139 passed; 0 failed' capture/release.log
grep -q 'Control Center backdrop verified' capture/recheck.log
grep -q 'backdrop":"[1-9]' capture/home.log
grep -q 'backdrop":"[1-9]' capture/clock.log
grep -q 'pass 45' capture/js.log
grep -q 'fail 0' capture/js.log
grep -q 'Live GPU device loss recovered with Canvas' capture/legacy.log
grep -q 'Verified RGBA' capture/display-check.log
grep -q 'layout, touch mapping, saved display and cold boot controls passed' capture/layout.log
grep -q '^Frame received WebGPU' capture/recheck.log
grep -q 'Verified live backdrop colors' capture/glass.log
grep -q 'Home Screen glass switched off and on' capture/recheck.log
grep -q 'Live GPU device loss recovered with Canvas' capture/recheck.log
grep -q 'closed, unchanged disks, one local request' capture/home.log
grep -q 'closed, unchanged disks, one local request' capture/clock.log
test -s lens/live-second.png
test -s capture/home-settled.png
test -s capture/home-home.png
test -s capture/clock-app.png
./make-source.sh
git -C Vetro apply --check --reverse ../release/Tabphone/changes.patch
if [[ "${1:-}" != --publish ]]; then exit; fi
cp capture/clock-app.png ../outputs/Tabphone-Clock.png
cp capture/home-home.png ../outputs/Tabphone-Home.png
cp lens/live-second.png ../outputs/Tabphone-Page2.png
cp capture/home-settled.png ../outputs/Tabphone-ControlCenter.png
cp capture/clock-settled.png ../outputs/Tabphone-ControlCenter-Clock.png
chmod 600 ../outputs/Tabphone-{Page2,ControlCenter,ControlCenter-Clock}.png
chmod 600 ../outputs/Tabphone-{Home,Clock}.png
cp capture/performance.md ../outputs/Tabphone-performance.md
chmod 644 ../outputs/Tabphone-performance.md
zsh deliver.sh
zsh capture/verify.sh
folder=$(TMPDIR="$PWD/geometry" "../outputs/Open Tabphone.command" --check)
cmp "$folder/Tabphone.tps" checkpoints/NativeDisplay.tps
for f in Image rootfs.img data.img;do test -r "$folder/$f";done
echo "Packaged launcher checks passed"
