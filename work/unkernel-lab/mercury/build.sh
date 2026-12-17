#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Build the opt-in lab compiler in a local staging directory. Never patch
# the reference bridge, the browser files or the image supplied by a user.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p tmp/mercury
python3 - <<'PY'
from pathlib import Path
import hashlib,shutil,subprocess
root=Path('../metal-bridge')
dst=Path('tmp/mercury')
for name,expected in [
    ('lib.rs','03350a442abed5a536dfee520de9e362c1fdf667603e073eda55665c8f00cc8b'),
    ('siri.rs','e33c1965fb0e9266ba0212e4f2bac98be4fc1e7df9674b5fdec18a0b87b72e7e')]:
    if hashlib.sha256((root/'src'/name).read_bytes()).hexdigest()!=expected:
        raise ValueError(f'Check bridge version for {name}')
for file in ('Cargo.toml','Cargo.lock'):
    shutil.copyfile(root/file,dst/file)
shutil.copytree(root/'src',dst/'src',dirs_exist_ok=True)
shutil.copyfile('mercury/mercury.rs',dst/'src/mercury.rs')
subprocess.run(['git','apply','--no-index','--whitespace=error',str(Path('mercury/bridge.patch').resolve())],
               cwd=dst,check=True)
PY
if [[ "${1:-}" = --prepare-only ]]; then exit 0; fi
cd tmp/mercury
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-nightly-2026-10-25}"
cargo build --locked --release -Zbuild-std=std,panic_abort --target wasm32-unknown-unknown
