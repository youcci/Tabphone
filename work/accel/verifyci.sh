set -eu
file=Vetro/crates/vetro-machine/src/blend.rs
cp "$file" accel/checksaved.rs
function shadow_restore() {
 cp accel/checksaved.rs "$file"
}
trap shadow_restore EXIT
python3 accel/verifyci.py
zsh milestone/build.sh "$1"
python3 accel/checkstats.py "$1,4,96,24"
