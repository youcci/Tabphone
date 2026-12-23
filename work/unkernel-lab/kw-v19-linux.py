# SPDX-License-Identifier: GPL-2.0-only
"""Linux kernel patch wrapper for Tabphone v19:
Inherits all verified Tabphone v18..v4 kernel optimizations (exact 80-import ABI parity,
metal-scoped tp_shmem_evict_gen + writeout guard).
"""
from pathlib import Path
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v18-linux.py'), str(ksrc), *extra], check=True)
print(f'Applied kw-v19-linux (inheriting v18 metal-scoped shmem guard) to {ksrc}')
