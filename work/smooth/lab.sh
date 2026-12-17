set -eu
umask 077
export CARGO_BUILD_JOBS=2 CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25
cd smooth/lab/Vetro
rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/translate.rs
cargo test --locked -p vetro-jit --lib >../../loops-unit.log 2>&1 || { tail -16 ../../loops-unit.log;exit 1; }
export CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 VETRO_JC_ENTRIES=131072
CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="-C target-feature=+simd128,+bulk-memory" cargo build --locked -Zbuild-std=std,panic_abort --release --target wasm32-unknown-unknown -p vetro-wasm >../../loops-single.log 2>&1 || { tail -15 ../../loops-single.log;exit 1; }
sh tools/wasm-threads.sh >../../loops-threads.log 2>&1 || { tail -16 ../../loops-threads.log;exit 1; }
node ../app/build.mjs ../../../stretch/loops.html
