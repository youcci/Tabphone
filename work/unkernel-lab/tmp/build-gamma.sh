set -eu
cd ../metal-bridge
export RUSTUP_TOOLCHAIN=nightly-2026-10-25
cargo test --locked --offline --lib
cargo build --locked --offline --release -Zbuild-std=std,panic_abort --target wasm32-unknown-unknown
