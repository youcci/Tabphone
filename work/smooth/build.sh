set -eu
(cd Vetro; rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/{sys,translate}.rs crates/vetro-machine/src/{lib,shape,merge,half,blend}.rs)
zsh stretch/buildboth.sh "$1"
mkdir -p "smooth/$1"
cp Vetro/target/wasm32-unknown-unknown/release/*.wasm "smooth/$1/"
cp Vetro/crates/vetro-jit/src/{sys,translate}.rs Vetro/crates/vetro-machine/src/{merge,shape,half,blend}.rs "smooth/$1/"
