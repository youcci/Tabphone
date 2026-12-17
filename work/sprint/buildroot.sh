set -eu
export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25
(cd Vetro; rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/{translate,helper}.rs; cargo test --locked -p vetro-jit --lib root_steps) >sprint/roottest.log 2>&1 || { tail -18 sprint/roottest.log; exit 1; }
tail -5 sprint/roottest.log
zsh stretch/buildboth.sh swift
