set -eu
cp span/release/parallel.rs smooth/lab/Vetro/crates/vetro-machine/src/machine/parallel.rs
cp span/release/{checkpoint,tests}.mjs smooth/lab/app/
cp app/worker.mjs smooth/lab/app/worker.mjs
(cd smooth/lab/Vetro; rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-machine/src/machine/parallel.rs)
cp smooth/lab/Vetro/crates/vetro-machine/src/machine/parallel.rs span/release/
(cd smooth/lab; node --test --test-name-pattern='large multi-core saves|restore reuses bounded' app/tests.mjs) >span/unit.log 2>&1 || { tail -18 span/unit.log;exit 1; }
tail -9 span/unit.log
(cd smooth/lab/Vetro; CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25 cargo test --locked -p vetro-machine --lib worker) >span/native.log 2>&1 || { tail -19 span/native.log;exit 1; }
tail -6 span/native.log
