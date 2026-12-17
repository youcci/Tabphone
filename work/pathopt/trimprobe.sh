set -eu
umask 077
wasm=Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm
jit=Vetro/crates/vetro-jit/src
par=Vetro/crates/vetro-machine/src/machine/parallel.rs
cmp pathopt/trim/vetro_wasm_threads.wasm "$wasm"
cmp orbit/parallel.rs "$par"
for f in state sys; do cmp "orbit/$f.rs" "$jit/$f.rs"; done
cmp pathopt/trim.rs "$jit/translate.rs"
trap 'cp pathopt/trim/vetro_wasm_threads.wasm "$wasm"; cp orbit/parallel.rs "$par"; cp orbit/{state,sys}.rs "$jit/"; cp pathopt/trim.rs "$jit/translate.rs"' EXIT
python3 pathopt/trimprobe.py
zsh stretch/build.sh trimsample
sed 's@runphase.html@trimsample.html@g;s@sprint/runphase.mjs@pathopt/trimsample.mjs@g' sprint/phase.py > pathopt/trimapp.py
python3 pathopt/trimapp.py
