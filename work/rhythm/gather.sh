set -eu
function restore_files(){
    cp rhythm/tint-sys.rs Vetro/crates/vetro-jit/src/sys.rs
    cp rhythm/tint-blend.rs Vetro/crates/vetro-machine/src/blend.rs
}
trap restore_files EXIT
python3 rhythm/gather.py
zsh stretch/build.sh gather
python3 rhythm/make-app.py gather,4,96,24
