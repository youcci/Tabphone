#!/bin/zsh
set -eu
out=../outputs
git -C Vetro diff --check
(cd Vetro; rustfmt +stable --edition 2024 --check --config skip_children=true crates/vetro-jit/src/{sys,helper,state,translate}.rs tests/isa/tests/system_probe.rs)
cmp Tabphone.html "$out/Tabphone.html"
cmp "Open Tabphone.command" "$out/Open Tabphone.command"
cmp metal/settings-settled.png "$out/Tabphone-ControlCenter-Settings.png"
cmp metal/time-app.png "$out/Tabphone-Clock.png"
cmp metal/front-home.png "$out/Tabphone-Home.png"
cmp lens/live-second.png "$out/Tabphone-Page2.png"
cmp metal/front-settled.png "$out/Tabphone-ControlCenter.png"
cmp vgpu/performance.md "$out/Tabphone-performance.md"
cmp metal/time-settled.png "$out/Tabphone-ControlCenter-Clock.png"
unzip -tq "$out/Tabphone-source.zip"
python3 - <<'PY'
from pathlib import Path
import zipfile
z=zipfile.ZipFile('../outputs/Tabphone-source.zip')
for info in z.infolist():
 p=Path(info.filename)
 assert p.parts[0]=='Tabphone' and '..' not in p.parts
 assert not set(['node_modules','target','checkpoints','.git']) & set(p.parts)
 assert p.suffix.lower() not in ('.tps','.img','.wasm','.ipsw','.log','.metallib','.air','.bc','.wgsl')
 if p.name in ['README.md','changes.patch']:assert b'/Users/youcci' not in z.read(info)
 assert not (info.external_attr>>16)&0o170000==0o120000
for rel in [str(s) for s in Path('metal-bridge').iterdir() if s.is_file()]+['metal-bridge/src/lib.rs',"Vetro/crates/vetro-machine/src/material.rs","Vetro/crates/vetro-machine/src/backdrop.rs",'Vetro/crates/vetro-machine/src/lib.rs','Vetro/crates/vetro-jit/src/sys.rs','Vetro/crates/vetro-machine/src/composite.rs','Vetro/crates/vetro-machine/src/merge.rs','Vetro/crates/vetro-machine/src/half.rs','Vetro/crates/vetro-machine/src/shape.rs','Vetro/crates/vetro-cpu/src/exec.rs','Vetro/crates/vetro-cpu/src/sys/tests.rs','Vetro/crates/vetro-mmu/src/tests.rs','Vetro/web/node/vetro.mjs','Vetro/crates/vetro-machine/src/tint.rs','Vetro/crates/vetro-cpu/src/simd/fp.rs','Vetro/crates/vetro-cpu/src/sys/step.rs','Vetro/crates/vetro-machine/src/board.rs','Vetro/crates/vetro-machine/src/machine/parallel.rs','Vetro/crates/vetro-jit/src/translate.rs','app/check-arm64.mjs','app/check-display.mjs','README.md','build.sh','Open Tabphone.command','Vetro/docs/specs/jit.md','Vetro/crates/vetro-jit/src/sys.rs','Vetro/crates/vetro-jit/src/helper.rs','Vetro/crates/vetro-jit/src/driver.rs','Vetro/crates/vetro-jit/src/translate/fp.rs','Vetro/crates/vetro-jit/src/translate/vec.rs','Vetro/crates/vetro-jit-native/tests/sys_parity.rs','Vetro/crates/vetro-jit-native/tests/parity.rs','Vetro/crates/vetro-mmu/src/tlb.rs','Vetro/web/node/page-disk.mjs','Vetro/crates/vetro-wasm/src/lib.rs','Vetro/crates/vetro-machine/src/carryseed.rs','Vetro/crates/vetro-machine/src/panel.rs','Vetro/crates/vetro-machine/src/panel_motion.rs','Vetro/crates/vetro-machine/src/machine/parallel.rs','Vetro/crates/vetro-machine/src/board.rs','Vetro/crates/vetro-cpu/src/sys/step.rs','Vetro/crates/vetro-jit-native/src/lib.rs','Vetro/crates/vetro-machine/src/blend.rs','Vetro/web/node/blend.mjs','Vetro/crates/vetro-jit/src/translate.rs','Vetro/crates/vetro-jit/src/state.rs','Vetro/tests/isa/tests/system_probe.rs']+[str(s) for s in Path('virtual-metal').rglob('*') if s.is_file() and 'build' not in s.parts]+[str(s) for s in Path('app').iterdir() if s.is_file()]:
 assert z.read('Tabphone/'+rel)==Path(rel).read_bytes(),rel
assert b'TIMINGS' not in z.read('Tabphone/README.md')
print(len(z.infolist()),'entries checked. Source matches.')
PY
stage=$(mktemp -d "$PWD/next/unpack.XXXXXX")
unzip -q "$out/Tabphone-source.zip" -d "$stage"
ln -s "$PWD/Vetro/target" "$stage/Tabphone/Vetro/target"
(
 cd "$stage/Tabphone/metal-bridge"
 export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true
 cargo build --locked --release -Zbuild-std=std,panic_abort --target wasm32-unknown-unknown
)
cmp "$stage/Tabphone/metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm" metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm
bash "$stage/Tabphone/virtual-metal/build-guest.sh"
cmp virtual-metal/build/device.tar "$stage/Tabphone/virtual-metal/build/device.tar"
node "$stage/Tabphone/app/build.mjs" "$stage/rebuilt.html"
cmp "$stage/rebuilt.html" "$out/Tabphone.html"
echo 'Extracted app bundled identically using release Wasm binaries.'
shasum -a 256 "$out"/Tabphone.html "$out"/Tabphone-source.zip
