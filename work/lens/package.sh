set -eu
git -C Vetro diff --check
node app/build.mjs ../lens/rebuilt.html
cmp lens/rebuilt.html Tabphone.html
cmp Vetro/crates/vetro-jit/src/translate.rs cadence2/final.rs
for artifact in vetro_wasm vetro_wasm_threads;do
  cmp Vetro/target/wasm32-unknown-unknown/release/$artifact.wasm cadence2/release/$artifact.wasm
done
grep -q 'pass 40' lens/js.log
grep -q 'fail 0' lens/js.log
grep -q 'Live GPU device loss recovered with Canvas' lens/legacy.log
grep -q 'Verified RGBA' lens/display-check.log
grep -q 'layout, touch mapping, saved display and cold boot controls passed' lens/layout.log
grep -q '^Frame received WebGPU' lens/recheck.log
grep -q 'Verified live backdrop colors' lens/glass.log
grep -q 'Home Screen glass switched off and on' lens/recheck.log
grep -q 'Live GPU device loss recovered with Canvas' lens/recheck.log
grep -q 'closed, unchanged disks, one local request' lens/live.log
grep -q 'closed, unchanged disks, one local request' lens/ccfinal.log
test -s lens/live-second.png
test -s lens/ccfinal-settled.png
test -s lens/live-home.png
test -s lens/live-clock.png
./make-source.sh
git -C Vetro apply --check --reverse ../release/Tabphone/changes.patch
if [[ "${1:-}" != --publish ]]; then exit; fi
cp lens/live-clock.png ../outputs/Tabphone-Clock.png
cp lens/live-home.png ../outputs/Tabphone-Home.png
cp lens/live-second.png ../outputs/Tabphone-Page2.png
cp lens/ccfinal-settled.png ../outputs/Tabphone-ControlCenter.png
chmod 600 ../outputs/Tabphone-{Page2,ControlCenter}.png
chmod 600 ../outputs/Tabphone-{Home,Clock}.png
cp lens/performance.md ../outputs/Tabphone-performance.md
chmod 644 ../outputs/Tabphone-performance.md
zsh deliver.sh
zsh lens/verify.sh
folder=$(TMPDIR="$PWD/geometry" "../outputs/Open Tabphone.command" --check)
cmp "$folder/Tabphone.tps" checkpoints/NativeDisplay.tps
for f in Image rootfs.img data.img;do test -r "$folder/$f";done
echo "Packaged launcher checks passed"
