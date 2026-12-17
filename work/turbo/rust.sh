#!/bin/zsh
set -eu
cd Vetro
export CARGO_BUILD_JOBS=1 RUSTUP_TOOLCHAIN=nightly-2026-10-25
nice -n 18 cargo test --locked -p vetro-isa-tests --test system_probe --test system
nice -n 18 cargo test --locked -p vetro-machine --lib -- --test-threads=2
