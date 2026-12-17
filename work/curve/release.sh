set -eu
umask 077
mkdir -p curve/arc
cp Vetro/target/wasm32-unknown-unknown/release/{vetro_wasm,vetro_wasm_threads}.wasm curve/arc/
node app/build.mjs ../curve/verify.html
cmp stretch/arc.html curve/verify.html
cp Vetro/crates/vetro-machine/src/{shape,blend}.rs curve/arc/
cp Vetro/crates/vetro-jit/src/sys.rs curve/arc/
