set -eu
umask 077
wasm=Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm
jit=Vetro/crates/vetro-jit/src
par=Vetro/crates/vetro-machine/src/machine/parallel.rs
cmp orbit/thermal/vetro_wasm_threads.wasm "$wasm"
cmp orbit/parallel.rs "$par"
for f in state sys; do cmp "orbit/$f.rs" "$jit/$f.rs"; done
cmp orbit/fusion.rs "$jit/translate.rs"
trap 'cp orbit/thermal/vetro_wasm_threads.wasm "$wasm"; cp orbit/parallel.rs "$par"; cp orbit/{state,sys}.rs "$jit/"; cp orbit/fusion.rs "$jit/translate.rs"' EXIT
python3 orbit/probe.py
zsh stretch/build.sh orbitsample
sed 's@runphase.html@orbitsample.html@g;s@sprint/runphase.mjs@orbit/sample.mjs@g' sprint/phase.py > orbit/gen.py
python3 orbit/gen.py
