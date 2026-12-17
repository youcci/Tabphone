set -eu
cd Vetro
rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-{cpu/src/sys/step,machine/src/{lib,carryseed,machine,machine/parallel}}.rs
