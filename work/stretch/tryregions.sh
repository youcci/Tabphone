set -eu
export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25
cd Vetro
sed -i '' 's/s.resolves < 100 \&\& s.jc_evicts == 0/s.resolves < 100 \&\& s.jc_ctx == 0/' crates/vetro-jit-native/tests/sys_parity.rs
cargo test --locked --release -p vetro-jit-native --test sys_parity jump_cache_second_way > ../stretch/nativepair.log 2>&1 || { tail -18 ../stretch/nativepair.log;exit 1; }
cd ..
zsh stretch/build.sh halves
src=Vetro/crates/vetro-jit/src/translate.rs
cp "$src" stretch/jit64.rs
trap 'cp stretch/jit64.rs "$src"' EXIT
sed -i '' 's/pub const MAX_REGION: usize = 64;/pub const MAX_REGION: usize = 128;/' "$src"
zsh stretch/build.sh regions
