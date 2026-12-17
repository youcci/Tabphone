set -eu
cd Vetro
export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25
rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/translate/{vec,fp}.rs crates/vetro-jit-native/tests/parity.rs crates/vetro-jit/src/helper.rs
cargo test --release --locked -p vetro-jit-native --test parity more_integer_simd >../stretch/vec-check.log 2>&1 || { tail -38 ../stretch/vec-check.log; exit 1; }
tail -8 ../stretch/vec-check.log
