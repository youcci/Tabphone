# SPDX-License-Identifier: GPL-2.0-only
"""Patch arch/wasm in linux-wasm-kernel for Tabphone v6:
- Inherits Tabphone v5 (v4 ISA/FP16 + SMP spin backoff tuning).
- Exports `tp_yield_us` (u32, default 20000 us = 20 ms) in arch/wasm/Makefile
  and arch/wasm/kernel/traps.c so the browser host can dynamically drop the
  JSPI yield interval to 6 ms during active touch/drag gestures while keeping
  full 20 ms batching throughput during boot and idle.
- Tightens kwvsock RX OOM retry delay from 10 ms to 1 jiffy for lower tail latency.
"""
from pathlib import Path
import os
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v5-linux.py'), str(ksrc), *extra], check=True)

def edit(rel, replacements):
    p = ksrc / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)

if os.environ.get('KW_V6_TOUCH_YIELD', '1') == '1':
    edit('arch/wasm/Makefile', [
        ('LDFLAGS_vmlinux += --export=_end --export=kw_prof',
         'LDFLAGS_vmlinux += --export=_end --export=kw_prof --export=tp_yield_us'),
    ])
    edit('arch/wasm/kernel/traps.c', [
        ('''/* Let the host event loop breathe at least this often while user code runs. */
#define KW_YIELD_NS	(20 * NSEC_PER_MSEC)''',
         '''/* Let the host event loop breathe at least this often while user code runs.
 * Exported so the browser host can shorten the yield cadence during active
 * touch/drag gestures (e.g. 6000 us) while keeping 20000 us during boot/idle.
 */
#define KW_YIELD_NS	(20 * NSEC_PER_MSEC)
u32 tp_yield_us __aligned(4) = 20000;'''),
        ('\tbool yield = now - last_yield_ns >= KW_YIELD_NS;',
         '\tu64 yield_ns = (u64)clamp_t(u32, READ_ONCE(tp_yield_us), 2000U, 20000U) * 1000ULL;\n\tbool yield = now - last_yield_ns >= yield_ns;'),
    ])
    edit('net/vmw_vsock/kwvsock.c', [
        ('\t\t\tqueue_delayed_work_on(KWVSOCK_CPU, system_percpu_wq,\n\t\t\t\t\t      &kwvsock.rx_work, msecs_to_jiffies(10));',
         '\t\t\tqueue_delayed_work_on(KWVSOCK_CPU, system_percpu_wq,\n\t\t\t\t\t      &kwvsock.rx_work, 1);'),
    ])
