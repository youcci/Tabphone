#!/bin/zsh
set -eu
cp Vetro/crates/vetro-jit/src/sys.rs milestone/timing/sys.rs
restore_emu() {
  cp milestone/timing/sys.rs Vetro/crates/vetro-jit/src/sys.rs
  cp milestone/timing/panel.rs Vetro/crates/vetro-machine/src/panel.rs
}
trap restore_emu EXIT
python3 milestone/instrument.py
zsh milestone/build.sh "$1"
python3 milestone/tracing.py "$1,4,96,24"
