set -eu
cd Vetro
export CARGO_BUILD_JOBS=2 CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25
rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/{sys,state,translate}.rs crates/vetro-jit-native/tests/sys_parity.rs
cargo test --locked -p vetro-jit-native --test sys_parity ldtr_sttr_at_el1_use_the_el0_tlb_of_the_same_tables >../active/bank.log 2>&1 || { tail -16 ../active/bank.log|cut -c1-196;exit 1; }
tail -3 ../active/bank.log
