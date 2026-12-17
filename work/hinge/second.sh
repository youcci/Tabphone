set -eu
trap 'cp hinge/candidate.rs Vetro/crates/vetro-jit/src/sys.rs; cp hinge/parallel.rs Vetro/crates/vetro-machine/src/machine/parallel.rs; cp hinge/candidate.wasm Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm' EXIT
python3 hinge/second.py
zsh stretch/build.sh selective
sed "s@runphase.html@selective.html@g;s@sprint/runphase.mjs@hinge/runphase.mjs@g" sprint/phase.py > hinge/phase.py
python3 hinge/phase.py
