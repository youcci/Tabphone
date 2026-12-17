set -eu
python3 batchscan/install.py
cd smooth/lab/Vetro
rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/translate.rs
cd ../../..
zsh chron/build.sh lines
