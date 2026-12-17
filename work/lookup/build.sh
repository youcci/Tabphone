set -eu
umask 077
wasm=Vetro/target/wasm32-unknown-unknown/release
jit=Vetro/crates/vetro-jit/src/translate.rs
cmp lookup/base/vetro_wasm_threads.wasm "$wasm/vetro_wasm_threads.wasm"
cmp lookup/base/translate.rs "$jit"
trap 'cp lookup/base/vetro_wasm*.wasm "$wasm/";cp lookup/base/translate.rs "$jit"' EXIT
for name in "$@";do
  cp "lookup/$name.rs" "$jit"
  (cd Vetro; rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/translate.rs)
  cp "$jit" "lookup/$name.rs"
  zsh stretch/buildboth.sh "$name"
  mkdir -p "lookup/$name"
  cp "$wasm"/vetro_wasm*.wasm "lookup/$name/"
  echo "$name built"
done
