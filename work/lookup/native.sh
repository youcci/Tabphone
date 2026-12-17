set -eu
cd Vetro
export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true
cargo test --locked --release -p vetro-jit-native --test sys_parity second_way_observes >../lookup/native.log 2>&1 || { grep -E 'FAILED|panicked|left:|right:|error' ../lookup/native.log|head -11|cut -c1-136;exit 1; }
tail -5 ../lookup/native.log
