#!/bin/zsh
set -eu
cd Vetro
export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25
rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/{sys,translate,state}.rs
cargo test --locked -p vetro-jit --lib > ../milestone/units.log 2>&1 || { tail -22 ../milestone/units.log; exit 1; }
tail -3 ../milestone/units.log
