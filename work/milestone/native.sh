#!/bin/zsh
set -eu
cd Vetro
export CARGO_BUILD_JOBS=2 CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25
cargo test --locked -p vetro-machine -p vetro-cpu -p vetro-mmu -p vetro-platform -p vetro-jit --lib -- --test-threads=2
cargo test --locked -p vetro-isa-tests --test system_probe --test system -- --test-threads=2
