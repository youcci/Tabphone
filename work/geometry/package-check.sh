set -eu
git -C Vetro diff --check
node app/build.mjs ../geometry/rebuilt.html
cmp geometry/rebuilt.html Tabphone.html
cmp Vetro/crates/vetro-jit/src/translate.rs cadence2/final.rs
for artifact in vetro_wasm vetro_wasm_threads;do
  cmp Vetro/target/wasm32-unknown-unknown/release/$artifact.wasm cadence2/release/$artifact.wasm
done
grep -q 'pass 36' geometry/large.log
grep -q 'fail 0' geometry/large.log
grep -q 'Live GPU device loss recovered with Canvas' geometry/legacy.log
grep -q 'Verified RGBA' geometry/display-check.log
grep -q 'layout, touch mapping, saved display and cold boot controls passed' geometry/layout.log
grep -q '^Frame received WebGPU' geometry/recheck.log
test -s geometry/home.png
test -s geometry/clock.png
./make-source.sh
git -C Vetro apply --check --reverse ../release/Tabphone/changes.patch
if [[ "${1:-}" != --publish ]]; then exit; fi
cp geometry/clock.png ../outputs/Tabphone-Clock.png
cp geometry/home.png ../outputs/Tabphone-Home.png
cp geometry/test-page0.png ../outputs/Tabphone-Page2.png
chmod 600 ../outputs/Tabphone-Page2.png
chmod 600 ../outputs/Tabphone-{Home,Clock}.png
cp geometry/performance.md ../outputs/Tabphone-performance.md
chmod 644 ../outputs/Tabphone-performance.md
zsh deliver.sh
zsh geometry/verify.sh
folder=$(TMPDIR="$PWD/geometry" "../outputs/Open Tabphone.command" --check)
cmp "$folder/Tabphone.tps" checkpoints/NativeDisplay.tps
for f in Image rootfs.img data.img;do test -r "$folder/$f";done
echo "Packaged launcher checks passed"
