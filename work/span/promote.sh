set -eu
cmp orbit/parallel.rs Vetro/crates/vetro-machine/src/machine/parallel.rs
cmp pathentry/report.md README.md
cmp Tabphone.html ../outputs/Tabphone.html
mkdir -p span/previous
cp app/{measure,checkpoint,tests}.mjs span/previous/
cp span/release/parallel.rs Vetro/crates/vetro-machine/src/machine/
cp span/release/*.mjs app/
git -C Vetro diff --check
zsh stretch/buildboth.sh relay >span/build.log 2>&1 || { tail -15 span/build.log;exit 1; }
cp Vetro/target/wasm32-unknown-unknown/release/{vetro_wasm,vetro_wasm_threads}.wasm span/release/
cp stretch/relay.html span/release/
python3 span/wasm.py
cp stretch/relay.html Tabphone.html
