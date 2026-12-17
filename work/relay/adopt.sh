set -eu
cmp relay/base/translate.rs Vetro/crates/vetro-jit/src/translate.rs
cp relay/stacklink.rs Vetro/crates/vetro-jit/src/translate.rs
cp relay/stacklink/vetro_wasm*.wasm Vetro/target/wasm32-unknown-unknown/release/
node app/build.mjs ../relay/rebuild.html
cmp relay/rebuild.html stretch/stacklink.html
