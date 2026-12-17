set -eu
python3 dispatch/hints.py
(cd smooth/lab/Vetro; rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/{sys,share}.rs)
zsh chron/build.sh offers
