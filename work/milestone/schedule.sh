#!/bin/zsh
set -eu
file=Vetro/crates/vetro-machine/src/machine/parallel.rs
panel=Vetro/crates/vetro-machine/src/panel.rs
mkdir -p milestone/pre-sched
cp "$file" "$panel" milestone/pre-sched/
restore_io() {
 cp milestone/pre-sched/parallel.rs "$file"
 cp milestone/pre-sched/panel.rs "$panel"
}
trap restore_io EXIT
python3 milestone/schedule.py
zsh milestone/build.sh "$1"
