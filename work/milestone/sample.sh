#!/bin/zsh
set -eu
file=Vetro/crates/vetro-machine/src/machine/parallel.rs
cp "$file" milestone/pre-sampled.rs
restore_file() {
 cp milestone/pre-sampled.rs "$file"
}
trap restore_file EXIT
python3 milestone/sample.py
zsh milestone/build.sh ms-profile
python3 milestone/printstat.py ms-profile,4,96,24
