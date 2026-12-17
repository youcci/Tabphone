set -eu
umask 077
wasm=Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm
jit=Vetro/crates/vetro-jit/src
par=Vetro/crates/vetro-machine/src/machine/parallel.rs
cmp relay/base/vetro_wasm_threads.wasm "$wasm"
cmp relay/base/parallel.rs "$par"
for f in state sys translate; do cmp "relay/base/$f.rs" "$jit/$f.rs"; done
trap 'cp relay/base/vetro_wasm_threads.wasm "$wasm"; cp relay/base/parallel.rs "$par"; cp relay/base/{state,sys,translate}.rs "$jit/"' EXIT
python3 relay/probe.py
zsh stretch/build.sh relayprobe
sed 's@trimsample.html@relayprobe.html@g;s@pathopt/trimsample.mjs@relay/phase.mjs@g;s@vetro_observed(),128@vetro_observed(),256@g' pathopt/trimapp.py >relay/app.py
python3 relay/app.py
