set -eu
trap 'cp hinge/sys.rs Vetro/crates/vetro-jit/src/sys.rs; cp hinge/parallel.rs Vetro/crates/vetro-machine/src/machine/parallel.rs; cp hinge/orig.wasm Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm' EXIT
python3 hinge/probe.py
zsh stretch/build.sh audit
sed "s@runphase.html@audit.html@g;s@sprint/runphase.mjs@hinge/runphase.mjs@g" sprint/phase.py > hinge/phase.py
python3 hinge/phase.py
