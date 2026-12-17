set -eu
umask 077
wasm=Vetro/target/wasm32-unknown-unknown/release
jit=Vetro/crates/vetro-jit/src/translate.rs
cmp relay/base/vetro_wasm_threads.wasm "$wasm/vetro_wasm_threads.wasm"
cmp relay/base/translate.rs "$jit"
trap 'cp relay/base/vetro_wasm*.wasm "$wasm/";cp relay/base/translate.rs "$jit"' EXIT
for name in "$@";do
  cp "relay/$name.rs" "$jit"
  (cd Vetro; rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/translate.rs)
  cp "$jit" "relay/$name.rs"
  zsh stretch/buildboth.sh "$name"
  mkdir -p "relay/$name"
  cp "$wasm"/vetro_wasm*.wasm "relay/$name/"
  echo "$name built"
done
