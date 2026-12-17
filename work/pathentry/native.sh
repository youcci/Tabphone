set -eu
python3 - <<'PY'
exec(open('chron/stats.py').read().split('code=Path')[0])
src=Path('Vetro/crates/vetro-jit-native/tests/sys_parity.rs')
txt=src.read_text()+'\n'+Path('pathentry/letters.rs').read_text()
(base/src).write_text(txt)
(base/'Vetro/crates/vetro-jit/src/translate.rs').write_bytes(Path('pathentry/translate.rs').read_bytes())
PY
cd smooth/lab/Vetro
rustfmt +stable --edition 2024 --config skip_children=true crates/vetro-jit-native/tests/sys_parity.rs
CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25 cargo test --locked --release -p vetro-jit-native --test sys_parity indexed_halfwords_keep >../../../pathentry/native.log 2>&1 || { tail -18 ../../../pathentry/native.log|cut -c1-168;exit 1; }
tail -6 ../../../pathentry/native.log
