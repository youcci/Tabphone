set -eu
cmp chron/release/translate.rs Vetro/crates/vetro-jit/src/translate.rs
cmp chron/release/sys_parity.rs Vetro/crates/vetro-jit-native/tests/sys_parity.rs
python3 batchscan/install.py main
python3 batchscan/bring.py
(cd Vetro; rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit/src/translate.rs crates/vetro-jit-native/tests/sys_parity.rs)
cmp Vetro/crates/vetro-jit/src/translate.rs smooth/lab/Vetro/crates/vetro-jit/src/translate.rs
git -C Vetro diff --check
cp stretch/lines.html batchscan/trial.html
zsh stretch/buildboth.sh lines
cmp stretch/lines.html batchscan/trial.html && echo 'Lab and production builds are identical.' || echo 'Use production for all remaining tests.'
