set -eu
file=Vetro/crates/vetro-machine/src/machine/parallel.rs
cp "$file" accel/tracesaved.rs
function trace_restore() {
 cp accel/tracesaved.rs "$file"
}
trap trace_restore EXIT
python3 accel/insn.py
zsh milestone/build.sh ac-insn
python3 milestone/printstat.py ac-insn,4,96,24
