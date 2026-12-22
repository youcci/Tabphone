# SPDX-License-Identifier: GPL-2.0-only
"""Patch arch/wasm in linux-wasm-kernel for Tabphone v16:
Inherits all verified Tabphone v15..v4 kernel improvements (exact 80-import ABI parity).
"""
from pathlib import Path
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v15-linux.py'), str(ksrc), *extra], check=True)

print(f'Applied kw-v16-linux (inheriting kw-v15-linux) to {ksrc}')
