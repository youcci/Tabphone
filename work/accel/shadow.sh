set -eu
file=Vetro/crates/vetro-machine/src/carryseed.rs
cp "$file" accel/pres.rs
function shadow_restore() {
 cp accel/pres.rs "$file"
}
trap shadow_restore EXIT
python3 accel/shadow.py
zsh milestone/build.sh "$1"
python3 accel/stats.py "$1,4,96,24"
