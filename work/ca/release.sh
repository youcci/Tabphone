set -eu
cd Vetro
export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true
rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-machine/src/{panel,backdrop,blend,material}.rs
(
 export CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1
 export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="-C target-feature=+simd128,+bulk-memory"
 cargo build --locked -Zbuild-std=std,panic_abort --release --target wasm32-unknown-unknown -p vetro-wasm
 VETRO_JC_ENTRIES=131072 sh tools/wasm-threads.sh
)
cargo test --locked -p vetro-cpu -p vetro-platform -p vetro-mmu -p vetro-machine -p vetro-jit --lib
