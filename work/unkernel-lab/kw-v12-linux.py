# SPDX-License-Identifier: GPL-2.0-only
"""Patch arch/wasm in linux-wasm-kernel for Tabphone v12:
Inherits all verified Tabphone v11..v4 kernel improvements (3x512 MiB LZ4 zram,
unevictable >=256 MiB Direct-RAM shmem, touch-active UI wakeup preemption,
tp_yield_us, tp_shmem_evict_gen) and adds:
1. Runtime-Tunable Dynamic JIT Threshold Export (tp_jit_threshold):
   - Exports `tp_jit_threshold` (u32, default 262144 for ABI parity) in
     arch/wasm/Makefile + arch/wasm/kernel/traps.c.
   - Synced per-CPU into kw_set_jit_threshold(wasm_kw_cpu, th) inside
     do_user_interrupt() whenever changed (single per-CPU cached u32 check).
2. Immediate Async JIT Module Install Wakeup (tp_jit_ready[32]):
   - Exports `tp_jit_ready` (32 x u32 per-CPU atomic flags) so jit-worker.mjs
     can signal a vCPU immediately upon finishing off-thread Wasm compilation,
     triggering kw_yield_to_host() on the very next slice (~0.3 ms) instead of
     waiting up to 20 ms for the periodic yield timer.
3. Extended Touch Yield Floor (1000 us..20000 us):
   - Lowers clamp_t floor on tp_yield_us from 2000 us -> 1000 us so active
     touch/drag gestures can ablate 2-4 ms yield cadence cleanly from JS.
"""
from pathlib import Path
import os
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v11-linux.py'), str(ksrc), *extra], check=True)


def edit(rel, replacements):
    p = ksrc / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


edit('arch/wasm/Makefile', [
    ('--export=tp_shmem_evict_gen',
     '--export=tp_shmem_evict_gen --export=tp_jit_threshold --export=tp_jit_ready'),
])

edit('arch/wasm/kernel/kwemu_stub.c', [
    ('void kw_host_reset(struct kw_cpu *cpu) { }',
     'void kw_host_reset(struct kw_cpu *cpu) { }\nvoid kw_set_jit_threshold(struct kw_cpu *cpu, uint32_t thresh) { }'),
])

edit('arch/wasm/kernel/traps.c', [
    ('''u32 tp_yield_us __aligned(4) = 20000;
atomic_t tp_shmem_evict_gen __aligned(4) = ATOMIC_INIT(1);
EXPORT_SYMBOL_GPL(tp_shmem_evict_gen);''',
     '''u32 tp_yield_us __aligned(4) = 20000;
atomic_t tp_shmem_evict_gen __aligned(4) = ATOMIC_INIT(1);
EXPORT_SYMBOL_GPL(tp_shmem_evict_gen);
u32 tp_jit_threshold __aligned(4) = 262144;
u32 tp_jit_ready[32] __aligned(4);
#ifdef CONFIG_SMP
static DEFINE_PER_CPU(u32, tp_last_jit_threshold_pcpu);
#define tp_last_jit_threshold (*this_cpu_ptr(&tp_last_jit_threshold_pcpu))
#else
static u32 tp_last_jit_threshold;
#endif'''),
    ('''\tu64 yield_ns = (u64)clamp_t(u32, READ_ONCE(tp_yield_us), 2000U, 20000U) * 1000ULL;
\tbool yield = now - last_yield_ns >= yield_ns;''',
     '''\tu32 req_th = READ_ONCE(tp_jit_threshold);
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
\t}'''),
])

print(f'Applied kw-v12-linux (tp_jit_threshold, tp_jit_ready, 1000us yield floor) to {ksrc}')
