set -eu
umask 077
wasm=Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm
jit=Vetro/crates/vetro-jit/src
par=Vetro/crates/vetro-machine/src/machine/parallel.rs
cmp pathopt/places/vetro_wasm_threads.wasm "$wasm"
cmp orbit/parallel.rs "$par"
for f in state sys; do cmp "orbit/$f.rs" "$jit/$f.rs"; done
cmp pathopt/places.rs "$jit/translate.rs"
trap 'cp pathopt/places/vetro_wasm_threads.wasm "$wasm"; cp orbit/parallel.rs "$par"; cp orbit/{state,sys}.rs "$jit/"; cp pathopt/places.rs "$jit/translate.rs"' EXIT
python3 pathopt/probe.py
zsh stretch/build.sh placessample
sed 's@runphase.html@placessample.html@g;s@sprint/runphase.mjs@pathopt/sample.mjs@g' sprint/phase.py > pathopt/gen.py
python3 pathopt/gen.py
