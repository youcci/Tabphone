set -eu
umask 077
cmp cadence2/initial.rs Vetro/crates/vetro-jit/src/translate.rs
cmp span/release/relay.html ../outputs/Tabphone.html
cp README.md cadence2/previous.md
cp cadence2/final.rs Vetro/crates/vetro-jit/src/translate.rs
git -C Vetro diff --check
zsh stretch/buildboth.sh folio >cadence2/build.log 2>&1 || { tail -15 cadence2/build.log;exit 1; }
cp Vetro/target/wasm32-unknown-unknown/release/{vetro_wasm,vetro_wasm_threads}.wasm cadence2/release/
cp stretch/folio.html cadence2/release/
python3 cadence2/wasm.py
cp stretch/folio.html Tabphone.html
