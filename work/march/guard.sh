set -eu
export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25
cd Vetro
rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/sys.rs crates/vetro-machine/src/{board,blend}.rs
cargo test --locked -p vetro-machine --lib preparing_a_span >../march/span.log 2>&1 || { tail -14 ../march/span.log; exit 1; }
cd ..
tail -4 march/span.log
zsh stretch/build.sh guard
