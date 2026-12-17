set -eu
f=Vetro/crates/vetro-machine/src/machine/parallel.rs
cmp "$f" rhythm/from-par.rs
trap 'cp rhythm/from-par.rs "$f"' EXIT
python3 rhythm/pcs.py
zsh stretch/build.sh rhythm-pcs
python3 rhythm/make-app.py rhythm-pcs,4,96,24
