# SPDX-License-Identifier: GPL-2.0-only
"""Patch arch/wasm in linux-wasm-kernel for Tabphone v7 (inherits v6 dynamic touch yield + kwvsock retry)."""
from pathlib import Path
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v6-linux.py'), str(ksrc), *extra], check=True)
