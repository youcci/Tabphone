set -eu
export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true
python3 drive/fast.py
cd Vetro
rustfmt +stable --edition 2024 crates/vetro-jit/src/helper.rs
cargo test --locked -p vetro-jit --lib helper::tests >../drive/tests.log 2>&1 || { tail -25 ../drive/tests.log;exit 1; }
tail -9 ../drive/tests.log
cd ..
zsh stretch/buildboth.sh drive
