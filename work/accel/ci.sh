set -eu
file=Vetro/crates/vetro-machine/src/blend.rs
cp "$file" accel/cisaved.rs
function trace_restore() {
 cp accel/cisaved.rs "$file"
}
trap trace_restore EXIT
python3 accel/ciprobe.py
zsh milestone/build.sh ac-ci
python3 milestone/printstat.py ac-ci,4,96,24
