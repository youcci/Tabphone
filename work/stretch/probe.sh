#!/bin/zsh
set -eu
umask 077
file=Vetro/crates/vetro-machine/src/machine/parallel.rs
jit=Vetro/crates/vetro-jit/src/sys.rs
wasm=Vetro/target/wasm32-unknown-unknown/release/vetro_wasm_threads.wasm
cp "$file" stretch/before-p.rs
cp "$jit" stretch/before-j.rs
cp "$wasm" stretch/before-threads.wasm
function trace_restore_stretch() {
 cp stretch/before-p.rs "$file"
 cp stretch/before-j.rs "$jit"
 cp stretch/before-threads.wasm "$wasm"
}
trap trace_restore_stretch EXIT
python3 accel/trace.py
python3 - <<'PY'
from pathlib import Path
p=Path('Vetro/crates/vetro-jit/src/sys.rs')
s=p.read_text()
a='        assert!(cfg.batch >= 1);'
assert s.count(a)==1
p.write_text(s.replace(a,'        let cfg=SysJitConfig{names:true,..cfg};\n'+a))
PY
zsh stretch/build.sh names
sed -e 's/\.\.\/perf/..\/stretch/' milestone/printstat.py >stretch/printstat.py
python3 stretch/printstat.py names,4,96,24
