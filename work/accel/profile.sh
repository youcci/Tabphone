set -eu
file=Vetro/crates/vetro-jit/src/sys.rs
cp "$file" accel/before-prof.rs
function profile_restore() {
 cp accel/before-prof.rs "$file"
}
trap profile_restore EXIT
python3 - <<'PY'
from pathlib import Path
p=Path('Vetro/crates/vetro-jit/src/sys.rs')
s=p.read_text()
a='        assert!(cfg.batch >= 1);'
assert s.count(a)==1
p.write_text(s.replace(a,'        let cfg=SysJitConfig{names:true,..cfg};\n'+a))
PY
zsh milestone/build.sh "$1"
