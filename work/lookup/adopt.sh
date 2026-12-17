set -eu
cmp lookup/base/translate.rs Vetro/crates/vetro-jit/src/translate.rs
cp lookup/lookupboth.rs Vetro/crates/vetro-jit/src/translate.rs
cp lookup/lookupboth/vetro_wasm*.wasm Vetro/target/wasm32-unknown-unknown/release/
node app/build.mjs ../lookup/rebuild.html
cmp lookup/rebuild.html stretch/lookupboth.html
