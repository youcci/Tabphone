#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Use a private staging tree. Never package guest shader libraries.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p tmp/renderbox
python3 - <<'PY'
from pathlib import Path
import hashlib,shutil
root=Path('../metal-bridge')
dst=Path('tmp/renderbox')
if hashlib.sha256((root/'src/lib.rs').read_bytes()).hexdigest()!='03350a442abed5a536dfee520de9e362c1fdf667603e073eda55665c8f00cc8b':
    raise ValueError('Check bridge version')
for name in ('Cargo.toml','Cargo.lock'):
    shutil.copyfile(root/name,dst/name)
shutil.copytree(root/'src',dst/'src',dirs_exist_ok=True)
shutil.copyfile('renderbox/renderbox.rs',dst/'src/renderbox.rs')
shutil.copyfile('renderbox/propagate.wgsl',dst/'src/propagate.wgsl')
shutil.copyfile('renderbox/primitive.rs',dst/'src/primitive.rs')
shutil.copyfile('renderbox/effects.rs',dst/'src/effects.rs')
p=dst/'src/lib.rs'
s=p.read_text()
for old,new in [
    ('mod path;', 'mod path;\nmod renderbox;'),
    ('let name = match profile {', 'let name = match profile {\n        160..=renderbox::LAST => renderbox::NAMES[profile - 160],'),
    ('    let Library::Metallib(lib) = parse(bytes)', '''    let (bytes,external)=renderbox::split(profile,bytes)?;
    let Library::Metallib(lib) = parse(bytes)'''),
    ('    let e = air::specialize(\n        code,','''    let linked=renderbox::linked(profile,external,&mut meter)?;
    let e = air::specialize_linked(
        code,'''),
    ('        &mut meter,\n    )\n    .map_err(|_| "specialize")?;', '        &linked,\n        &mut meter,\n    )\n    .map_err(|_| "specialize")?;'),
    ('if (145..=147).contains(&profile) {','if (160..=renderbox::LAST).contains(&profile) {\n        return renderbox::lower(&e, profile, f.bitcode, params);\n    }\n    if (145..=147).contains(&profile) {')]:
    if s.count(old)!=1:
        raise ValueError('Check bridge patch '+old)
    s=s.replace(old,new)
p.write_text(s)
PY
if [[ "${1:-}" = --prepare-only ]]; then exit 0; fi
cd tmp/renderbox
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-nightly-2026-10-25}"
cargo build --locked --release -Zbuild-std=std,panic_abort --target wasm32-unknown-unknown
