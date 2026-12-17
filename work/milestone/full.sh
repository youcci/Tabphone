#!/bin/zsh
set -eu
name="$1"
export CARGO_BUILD_JOBS=2 RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="-C target-feature=+simd128,+bulk-memory"
(cd Vetro; cargo build --locked -Zbuild-std=std,panic_abort --release --target wasm32-unknown-unknown -p vetro-wasm && VETRO_JC_ENTRIES=131072 sh tools/wasm-threads.sh) >"milestone/full-$name.log" 2>&1 || { tail -20 "milestone/full-$name.log";exit 1; }
node app/build.mjs
cp Tabphone.html "perf/$name.html"
LARGE=1 node --test app/tests.mjs >milestone/large.log 2>&1 || { tail -18 milestone/large.log; exit 1; }
tail -8 milestone/large.log
