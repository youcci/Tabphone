set -eu
umask 077
PYTHONPATH=graphics python3 dispatch/row.py
CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25 cargo run --release --locked --manifest-path smooth/oracle/Cargo.toml --bin luma >dispatch/row.log 2>&1 || { tail -16 dispatch/row.log |cut -c1-143;exit 1; }
tail -3 dispatch/row.log
