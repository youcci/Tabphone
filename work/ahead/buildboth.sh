set -eu
(cd Vetro; rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/sys.rs crates/vetro-machine/src/{composite,blend}.rs)
zsh stretch/buildboth.sh span
mkdir -p ahead/release
cp Vetro/target/wasm32-unknown-unknown/release/*.wasm ahead/release/
cp Vetro/crates/vetro-jit/src/{sys,translate}.rs Vetro/crates/vetro-machine/src/{composite,merge,shape,half,blend}.rs ahead/release/
