set -eu
cd Vetro
rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/translate.rs crates/vetro-jit-native/tests/sys_parity.rs
CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25 cargo test --locked --release -p vetro-jit-native --test sys_parity vector_fill_preserves >../dispatch/native.log 2>&1 || { tail -12 ../dispatch/native.log |cut -c1-165;exit 1; }
tail -6 ../dispatch/native.log
