set -eu
umask 077
python3 ahead/row.py
CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25 cargo run --release --locked --manifest-path smooth/oracle/Cargo.toml --bin colors >ahead/row.log 2>&1 || { tail -16 ahead/row.log |cut -c1-143;exit 1; }
tail -3 ahead/row.log
