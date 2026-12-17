set -eu
RUSTUP_TOOLCHAIN=nightly-2026-10-25 cargo run --bin check --offline --release --manifest-path curve/parity/Cargo.toml >curve/compare.log 2>&1 || { head -7 curve/compare.log;tail -6 curve/compare.log;exit 1; }
tail -2 curve/compare.log
