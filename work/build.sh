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
    VETRO_JC_ENTRIES=131072 sh tools/wasm-threads.sh
    cargo test --locked -p vetro-cpu -p vetro-platform -p vetro-mmu -p vetro-machine -p vetro-jit --lib
)
(
    cd metal-bridge
    cargo test --locked --lib
    cargo build --locked --release -Zbuild-std=std,panic_abort --target wasm32-unknown-unknown
)
bash virtual-metal/build-guest.sh
node --test app/tests.mjs
node app/build.mjs
