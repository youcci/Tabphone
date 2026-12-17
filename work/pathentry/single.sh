set -eu
export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true CARGO_BUILD_JOBS=4
export CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1
(cd smooth/lab/Vetro; export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="-C target-feature=+simd128,+bulk-memory"; cargo build --locked -Zbuild-std=std,panic_abort --release --target wasm32-unknown-unknown -p vetro-wasm) >pathentry/single.log 2>&1 || { tail -18 pathentry/single.log;exit 1; }
node smooth/lab/app/build.mjs "../../../stretch/wordmap.html"
