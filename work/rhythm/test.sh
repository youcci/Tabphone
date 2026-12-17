set -eu
export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true
python3 rhythm/literal.py
cat rhythm/from-test.rs rhythm/literal-test.rs > Vetro/crates/vetro-jit-native/tests/parity.rs
cd Vetro
rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/translate.rs crates/vetro-jit-native/tests/parity.rs
cargo test --locked --release -p vetro-jit-native --test parity vector_literal >../rhythm/test.log 2>&1 || { tail -27 ../rhythm/test.log;exit 1; }
tail -5 ../rhythm/test.log
