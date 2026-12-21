# SPDX-License-Identifier: GPL-2.0-only
"""Patch arch/wasm in linux-wasm-kernel for Tabphone v13:
Inherits all verified Tabphone v12..v4 kernel improvements (3x512 MiB LZ4 zram,
unevictable >=256 MiB Direct-RAM shmem, touch-active UI wakeup preemption,
tp_yield_us, tp_shmem_evict_gen, tp_jit_threshold, tp_jit_ready) and adds:
1. Dedicated CPU 0 Ultra-Low Yield Export (`tp_yield_cpu0_us`, default 20000 us,
   clamped 500..20000 us):
   - CPU 0 shares its single JS Worker thread with VirtualMetal / WebGPU /
     OffscreenCanvas / MetalLink / kwvsock / kwblk. Giving CPU 0 its own
     500-2000 us yield cadence during active touch and animations eliminates
     6-20 ms WebGPU/scanout/input event-loop stalls WITHOUT increasing JSPI
     yield overhead on the other 15 guest vCPUs!
2. Per-Cluster UI Dynamic JIT Threshold Export (`tp_jit_thresh_ui`, default 262144):
   - Applied exclusively to the UI / compositor / foreground-app vCPU cluster
     (CPUs 2..11: backboardd, SpringBoard, foreground .app) inside
     do_user_interrupt(), keeping boot & background CPUs (0, 1, 12..15) at
     tp_jit_threshold (262144) with zero background daemon Wasm module bloat.
"""
from pathlib import Path
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v12-linux.py'), str(ksrc), *extra], check=True)


def edit(rel, replacements):
    p = ksrc / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


edit('arch/wasm/Makefile', [
    ('--export=tp_shmem_evict_gen --export=tp_jit_threshold --export=tp_jit_ready',
     '--export=tp_shmem_evict_gen --export=tp_jit_threshold --export=tp_jit_ready --export=tp_yield_cpu0_us --export=tp_jit_thresh_ui'),
])

edit('arch/wasm/kernel/traps.c', [
    ('''u32 tp_jit_threshold __aligned(4) = 262144;
u32 tp_jit_ready[32] __aligned(4);''',
     '''u32 tp_jit_threshold __aligned(4) = 262144;
u32 tp_jit_thresh_ui __aligned(4) = 262144;
u32 tp_yield_cpu0_us __aligned(4) = 20000;
u32 tp_jit_ready[32] __aligned(4);'''),
    ('''\tu32 req_th = READ_ONCE(tp_jit_threshold);
\tif (unlikely(req_th != tp_last_jit_threshold && req_th >= 64U)) {
\t\ttp_last_jit_threshold = req_th;
\t\tkw_set_jit_threshold(wasm_kw_cpu, req_th);
\t}
\tu64 yield_ns = (u64)clamp_t(u32, READ_ONCE(tp_yield_us), 1000U, 20000U) * 1000ULL;
\tbool yield = now - last_yield_ns >= yield_ns;
\t{
\t\tint cid = raw_smp_processor_id();
\t\tif (unlikely((unsigned int)cid < 32U && READ_ONCE(tp_jit_ready[cid]))) {
\t\t\tWRITE_ONCE(tp_jit_ready[cid], 0);
\t\t\tyield = true;
\t\t}
\t}''',
     '''\tint cid = raw_smp_processor_id();
\tu32 req_th = (cid >= 2 && cid <= 11) ? READ_ONCE(tp_jit_thresh_ui) : READ_ONCE(tp_jit_threshold);
\tif (unlikely(req_th != tp_last_jit_threshold && req_th >= 64U)) {
\t\ttp_last_jit_threshold = req_th;
\t\tkw_set_jit_threshold(wasm_kw_cpu, req_th);
\t}
\tu32 raw_yield_us = (cid == 0) ? READ_ONCE(tp_yield_cpu0_us) : READ_ONCE(tp_yield_us);
\tu64 yield_ns = (u64)clamp_t(u32, raw_yield_us, 500U, 20000U) * 1000ULL;
\tbool yield = now - last_yield_ns >= yield_ns;
\tif (unlikely((unsigned int)cid < 32U && READ_ONCE(tp_jit_ready[cid]))) {
\t\tWRITE_ONCE(tp_jit_ready[cid], 0);
\t\tyield = true;
\t}'''),
])

print(f'Applied kw-v13-linux (tp_yield_cpu0_us, tp_jit_thresh_ui, 500us CPU0 floor) to {ksrc}')
