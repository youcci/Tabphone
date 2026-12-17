set -eu
python3 curve/install.py
(cd Vetro; rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-machine/src/{shape,blend}.rs)
zsh stretch/buildboth.sh "$1"
