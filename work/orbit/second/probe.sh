set -eu
umask 077
wasm=Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm
jit=Vetro/crates/vetro-jit/src
par=Vetro/crates/vetro-machine/src/machine/parallel.rs
cmp orbit/second/vetro_wasm_threads.wasm "$wasm"
cmp orbit/parallel.rs "$par"
for f in state sys; do cmp "orbit/$f.rs" "$jit/$f.rs"; done
cmp orbit/second/candidate.rs "$jit/translate.rs"
trap 'cp orbit/second/vetro_wasm_threads.wasm "$wasm"; cp orbit/parallel.rs "$par"; cp orbit/{state,sys}.rs "$jit/"; cp orbit/second/candidate.rs "$jit/translate.rs"' EXIT
python3 orbit/second/probe.py
zsh stretch/build.sh secondsample
sed 's@runphase.html@secondsample.html@g;s@sprint/runphase.mjs@orbit/second/sample.mjs@g' sprint/phase.py > orbit/second/gen.py
python3 orbit/second/gen.py
