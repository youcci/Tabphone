# SPDX-License-Identifier: GPL-2.0-only
"""Linux kernel patch for Tabphone v22:
Inherits all verified Tabphone v21..v4 kernel optimizations (exact 80-import ABI
parity, VM_EXEC-scoped TLB epoch, metal-scoped tp_shmem_evict_gen + writeout
guard, touch-active wakeup preemption, 3 ms SMP JIT task stickiness) and adds:

1. Independent Shared-Fast-Track Threshold Control (`arch/wasm/kernel/traps.c`):
   - Allows the host to pass an explicit `shared_fast_thresh` in `tp_page_heat_thresh`
     values `2..4095` (meaning `shared_fast_thresh = raw_ph * 64`, while `page_heat`
     stays `0`), keeping `0` = default `32768`, `1` = disabled, `>= 4096` = both
     `page_heat` and `shared_fast_thresh = 32768` — ZERO new Wasm ABI globals!
"""
from pathlib import Path
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v21-linux.py'), str(ksrc), *extra], check=True)


def edit(rel, replacements):
    p = ksrc / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


edit('arch/wasm/kernel/traps.c', [
    ('''\tu32 req_sf = (cid >= 2 && cid <= 11 && raw_ph != 1U && READ_ONCE(tp_yield_cpu0_us) <= 4000U) ? 32768U : 0U;''',
     '''\tu32 sf_val = (raw_ph >= 2U && raw_ph < 4096U) ? (raw_ph << 6) : (raw_ph >= 4096U ? 32768U : 0U);
\tu32 req_sf = (cid >= 2 && cid <= 11 && sf_val != 0U && READ_ONCE(tp_yield_cpu0_us) <= 4000U) ? sf_val : 0U;'''),
])

print(f'Applied kw-v22-linux to {ksrc}')
