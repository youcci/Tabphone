set -eu
export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25
LARGE=1 node --test app/tests.mjs >stretch/full-unit.log 2>&1 || { tail -22 stretch/full-unit.log;exit 1; }
cd Vetro
cargo test --locked -p vetro-cpu -p vetro-platform -p vetro-mmu -p vetro-machine -p vetro-jit --lib > ../stretch/all.log 2>&1 || { tail -22 ../stretch/all.log;exit 1; }
cargo test --locked -p vetro-isa-tests --test system_probe > ../stretch/isa.log 2>&1 || { tail -22 ../stretch/isa.log;exit 1; }
cargo test --locked --release -p vetro-jit-native > ../stretch/native.log 2>&1 || { tail -31 ../stretch/native.log;exit 1; }
rg 'test result:' ../stretch/{all,isa,native}.log
