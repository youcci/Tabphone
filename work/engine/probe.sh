set -eu
file=Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm
cp "$file" engine/probe/standard.wasm
cp Vetro/crates/vetro-jit/src/sys.rs engine/probe/standard.rs
function restore_image() {
 cp engine/probe/standard.wasm "$file"
 cmp engine/probe/standard.rs Vetro/crates/vetro-jit/src/sys.rs
 node app/build.mjs ../engine/probe/rebuild.html
 cmp engine/probe/rebuild.html Tabphone.html
}
trap restore_image EXIT
VETRO_JC_ENTRIES=131072 zsh accel/profile.sh jit-cost
