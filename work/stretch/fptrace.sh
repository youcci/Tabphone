set -eu
file=Vetro/crates/vetro-jit/src/helper.rs
wasm=Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm
cp "$file" stretch/before-fp.rs
cp "$wasm" stretch/before-fp-threads.wasm
function trace_restore_stretch() {
 cp stretch/before-fp.rs "$file"
 cp stretch/before-fp-threads.wasm "$wasm"
}
trap trace_restore_stretch EXIT
python3 stretch/fptrace.py
zsh stretch/build.sh ops
sed 's/Array.from(r,Number)/Array.from(r,String)/' stretch/printstat.py >stretch/opstat.py
python3 stretch/opstat.py ops,4,96,24
