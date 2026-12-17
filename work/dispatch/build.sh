set -eu
python3 dispatch/gpu.py
(cd Vetro; rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/{sys,translate}.rs crates/vetro-machine/src/{blend,composite}.rs crates/vetro-jit-native/tests/sys_parity.rs)
zsh stretch/buildboth.sh "$1"
