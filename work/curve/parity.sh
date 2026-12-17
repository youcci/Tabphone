set -eu
umask 077
export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="-C target-feature=+simd128,+bulk-memory"
cargo build -Zbuild-std=std,panic_abort --offline --manifest-path curve/parity/Cargo.toml --lib --release --target wasm32-unknown-unknown >curve/wtest.log 2>&1 || { tail -14 curve/wtest.log; exit 1; }
node --input-type=module -e 'import fs from "node:fs";const {instance}=await WebAssembly.instantiate(fs.readFileSync("curve/parity/target/wasm32-unknown-unknown/release/curveparity.wasm")); const n=instance.exports.verify(); console.log("Verified fresh and cached outputs in Wasm",n);if(n!==351744)process.exit(1)'
