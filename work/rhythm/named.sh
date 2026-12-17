set -eu
f=Vetro/crates/vetro-jit/src/translate.rs
cmp "$f" rhythm/from.rs
trap 'cp rhythm/from.rs "$f"' EXIT
sed 's/^        if names {$/        if true {/' rhythm/from.rs > "$f"
zsh stretch/build.sh named-drive
