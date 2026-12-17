set -eu
umask 077
python3 ahead/lens.py
export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true CARGO_BUILD_JOBS=4
export CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 VETRO_JC_ENTRIES=131072
(cd smooth/lab/Vetro; sh tools/wasm-threads.sh) >ahead/lens-build.log 2>&1 || { tail -18 ahead/lens-build.log;exit 1; }
tail -2 ahead/lens-build.log
node smooth/lab/app/build.mjs ../../../stretch/aheadlens.html
