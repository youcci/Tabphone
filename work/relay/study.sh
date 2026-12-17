set -eu
umask 077
python3 relay/study.py
export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true CARGO_BUILD_JOBS=4
export CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 VETRO_JC_ENTRIES=131072
(cd relay/trace/Vetro; sh tools/wasm-threads.sh) >relay/study-build.log 2>&1 || { tail -14 relay/study-build.log;exit 1; }
cp relay/stacklink/vetro_wasm.wasm relay/trace/Vetro/target/wasm32-unknown-unknown/release/
