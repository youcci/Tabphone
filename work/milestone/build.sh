#!/bin/zsh
set -eu
name="$1"
export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true CARGO_BUILD_JOBS=2
(cd Vetro; rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/{translate,sys}.rs; CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 sh tools/wasm-threads.sh) >"milestone/build-$name.log" 2>&1 || { tail -22 "milestone/build-$name.log";exit 1; }
python3 milestone/variant.py "$1,4,96,24"
