# SPDX-License-Identifier: GPL-2.0-only
"""Linux kernel patch for Tabphone v23:
Inherits all verified Tabphone v22..v4 kernel optimizations (exact 80-import ABI
parity, VM_EXEC-scoped TLB epoch, metal-scoped tp_shmem_evict_gen + writeout
guard, touch-active wakeup preemption, 3 ms SMP JIT task stickiness, independent
shared_fast_thresh control via tp_page_heat_thresh).
"""
from pathlib import Path
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v22-linux.py'), str(ksrc), *extra], check=True)
print(f'Applied kw-v23-linux to {ksrc}')
