set -eu
f=Vetro/crates/vetro-jit/src/translate.rs
cmp "$f" sprint/scalar.rs
trap 'cp sprint/scalar.rs "$f"' EXIT
sed 's/^        if names {$/        if true {/' sprint/scalar.rs > "$f"
zsh stretch/build.sh named-scalar
