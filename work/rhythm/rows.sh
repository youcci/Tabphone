set -eu
f=Vetro/crates/vetro-jit/src/sys.rs
g=Vetro/crates/vetro-machine/src/blend.rs
cmp "$f" rhythm/from-sys.rs
cmp "$g" rhythm/from-blend.rs
trap 'cp rhythm/from-sys.rs "$f"; cp rhythm/from-blend.rs "$g"' EXIT
python3 rhythm/luttrace.py
zsh stretch/build.sh rhythm-rows
python3 rhythm/make-app.py rhythm-rows,4,96,24
