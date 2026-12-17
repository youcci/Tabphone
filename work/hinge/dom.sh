set -eu
umask 077
cmp hinge/parallel.rs Vetro/crates/vetro-machine/src/machine/parallel.rs
cmp hinge/candidate.wasm Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm
trap 'cp hinge/parallel.rs Vetro/crates/vetro-machine/src/machine/parallel.rs; cp hinge/candidate.wasm Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm' EXIT
python3 hinge/domain.py
zsh stretch/build.sh domain
sed "s@runphase.html@domain.html@g;s@sprint/runphase.mjs@hinge/domain.mjs@g" sprint/phase.py > hinge/gen.py
python3 hinge/gen.py
