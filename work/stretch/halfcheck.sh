set -eu
cd Vetro
export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25
rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/helper.rs
cargo test --locked -p vetro-jit --lib helper >../stretch/halfcheck.log 2>&1 || { tail -24 ../stretch/halfcheck.log; exit 1; }
tail -8 ../stretch/halfcheck.log
