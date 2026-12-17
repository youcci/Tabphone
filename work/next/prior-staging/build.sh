#!/bin/sh
# Run in the source directory. Use an installed toolchain with rust-src.
set -eu
cd "$(dirname "$0")"
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-nightly-2026-10-25}"
npm ci --no-fund --no-audit
(
    cd Vetro
    export CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1
    export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="-C target-feature=+simd128,+bulk-memory"
    cargo build --locked -Zbuild-std=std,panic_abort --release --target wasm32-unknown-unknown -p vetro-wasm
    sh tools/wasm-threads.sh
    cargo test --locked -p vetro-cpu -p vetro-platform -p vetro-jit --lib
)
node --test app/tests.mjs
node app/build.mjs
