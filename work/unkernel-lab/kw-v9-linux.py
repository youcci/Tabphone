# SPDX-License-Identifier: GPL-2.0-only
"""Patch linux-wasm-kernel for Tabphone v9:
Inherits all verified Tabphone v8/v7/v6/v5/v4 kernel improvements:
- Dynamic tp_yield_us touch scheduling
- Exported tp_shmem_evict_gen + ~__GFP_MOVABLE & tp_shmem_migrate_folio (-EOPNOTSUPP)
  for >= 256 MiB shmem/memfd (zero-copy Direct Metal RAM integrity)
- kwvsock 1-jiffy retry + v5 SMP spin backoff + v4 ISA/FP16
"""
from pathlib import Path
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v8-linux.py'), str(ksrc), *extra], check=True)
