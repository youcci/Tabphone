set -eu
umask 077
wasm=Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm
jit=Vetro/crates/vetro-jit/src/sys.rs
blend=Vetro/crates/vetro-machine/src/blend.rs
cmp pathopt/trim/vetro_wasm_threads.wasm "$wasm"
cmp curve/old-sys.rs "$jit"
cmp curve/old-blend.rs "$blend"
trap 'cp pathopt/trim/vetro_wasm_threads.wasm "$wasm"; cp curve/old-sys.rs "$jit"; cp curve/old-blend.rs "$blend"' EXIT
python3 curve/fixture.py
zsh stretch/build.sh curvefixture
python3 rhythm/make-app.py curvefixture,4,96,24
