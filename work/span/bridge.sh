set -eu
umask 077
python3 span/bridge.py
(cd smooth/lab/Vetro; rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/sys.rs crates/vetro-machine/src/machine/parallel.rs)
zsh chron/build.sh onward
