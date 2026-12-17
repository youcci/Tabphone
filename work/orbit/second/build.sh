set -eu
wasm=Vetro/target/wasm32-unknown-unknown/release
src=Vetro/crates/vetro-jit/src/translate.rs
cmp orbit/fusion.rs "$src"
python3 orbit/wasm.py
trap 'cp orbit/fusion.rs "$src"; cp orbit/thermal/*.wasm "$wasm/"' EXIT
python3 orbit/second/gen.py
(cd Vetro; rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/translate.rs)
zsh stretch/buildboth.sh secondway
cp "$src" orbit/second/candidate.rs
cp "$wasm"/{vetro_wasm,vetro_wasm_threads}.wasm orbit/second/
