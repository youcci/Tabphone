set -eu
umask 077
export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true CARGO_BUILD_JOBS=4
export CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 VETRO_JC_ENTRIES=524288
(cd smooth/lab/Vetro; sh tools/wasm-threads.sh) >chron/$1-build.log 2>&1 || { tail -18 chron/$1-build.log;exit 1; }
node smooth/lab/app/build.mjs "../../../stretch/$1.html"
tail -2 chron/$1-build.log
