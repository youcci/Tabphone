set -eu
export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true
export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="-C target-feature=+simd128,+bulk-memory"
cargo build --manifest-path smooth/oracle/Cargo.toml -j 2 --locked --lib -Zbuild-std=std,panic_abort --release --target wasm32-unknown-unknown
node --input-type=module -e 'import fs from "node:fs";const {instance}=await WebAssembly.instantiate(fs.readFileSync("smooth/oracle/target/wasm32-unknown-unknown/release/smoothparity.wasm"),{});console.log("ARM64 vs wasm pixel and flag matches",instance.exports.verify())'
