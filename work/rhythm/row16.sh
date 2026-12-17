set -eu
function restore_files(){
    cp rhythm/tint-sys.rs Vetro/crates/vetro-jit/src/sys.rs
    cp rhythm/tint-blend.rs Vetro/crates/vetro-machine/src/blend.rs
}
trap restore_files EXIT
python3 rhythm/row16.py
zsh stretch/build.sh row16
python3 rhythm/make-app.py row16,4,96,24
