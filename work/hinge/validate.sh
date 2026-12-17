set -eu
umask 077
export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25
(cd Vetro; cargo test --locked --release -p vetro-jit-native --test sys_parity tlbi_by_ ) >hinge/remap.log 2>&1 || { tail -22 hinge/remap.log;exit 1; }
tail -6 hinge/remap.log
zsh stretch/buildboth.sh asid
cmp hinge/candidate.wasm Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm
zsh stretch/regress.sh
