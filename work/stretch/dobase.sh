set -eu
export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true
(cd Vetro; rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/{sys,driver,state,translate}.rs; cargo test --locked -p vetro-jit --lib > ../stretch/base-unit.log 2>&1) || { tail -14 stretch/base-unit.log; exit 1; }
tail -4 stretch/base-unit.log
zsh stretch/build.sh base
