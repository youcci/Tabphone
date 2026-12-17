set -eu
src=Vetro/crates/vetro-jit/src/translate.rs
wasm=Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm
cp "$src" march/synced.rs
cp "$wasm" march/synced.wasm
trap 'cp march/synced.rs "$src"; cp march/synced.wasm "$wasm"' EXIT
for n in 4 1;do
  sed "s/const CARRIED: u32 = 2;/const CARRIED: u32 = $n;/" march/synced.rs >"$src"
  zsh stretch/build.sh "carry$n"
done
