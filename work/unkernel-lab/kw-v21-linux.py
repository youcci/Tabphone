# SPDX-License-Identifier: GPL-2.0-only
"""Linux kernel patch for Tabphone v21:
Inherits all verified Tabphone v20..v4 kernel optimizations (exact 80-import ABI parity,
VM_EXEC-scoped TLB epoch, metal-scoped tp_shmem_evict_gen + writeout guard) and adds:

1. Restored Touch-Active UI Wakeup Preemption (`kernel/sched/fair.c`):
   - Tabphone v10's `wakeup_preempt_fair()` checked `tp_yield_us < 10000U`, which
     stopped firing once `LAB_TOUCH_YIELD_US` was raised to `20000` (while
     `tp_yield_bg_us` drops to `4000` during active touch/drag and returns to
     `20000` when idle).
   - Checking `(READ_ONCE(tp_yield_us) < 10000U || READ_ONCE(tp_yield_bg_us) < 10000U)`
     immediately restores UI wakeup preemption of background daemons during touch/drag,
     directly targeting the ~1.1-1.2 s background-daemon stutter freeze on Home drags!

2. JIT-Warm SMP Task Stickiness (`kernel/sched/fair.c`):
   - Raises `sysctl_sched_migration_cost` from `500000UL` (0.5 ms) to `3000000UL`
     (3.0 ms) so hot UI threads (SpringBoard, backboardd, QuartzCore) stay on their
     JIT-warm vCPU across consecutive 60 Hz frames instead of losing `npool`/`slot_ic`
     and block-decode locality every 0.5 ms.
"""
from pathlib import Path
import os
import re
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v20-linux.py'), str(ksrc), *extra], check=True)

OPT_PREEMPT_FIX = os.environ.get('KW_V21_PREEMPT_FIX', '1') == '1'
OPT_SCHED_STICKY = os.environ.get('KW_V21_SCHED_STICKY', '1') == '1'
OPT_SHARED_FAST_GATE = os.environ.get('KW_V21_SHARED_JIT_MAP', '1') == '1'


def edit(rel, replacements):
    p = ksrc / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


if OPT_SHARED_FAST_GATE:
    edit('arch/wasm/kernel/kwemu_stub.c', [
        ('void kw_set_page_heat(struct kw_cpu *cpu, uint32_t thresh) { }',
         'void kw_set_page_heat(struct kw_cpu *cpu, uint32_t thresh) { }\nvoid kw_set_shared_fast(struct kw_cpu *cpu, uint32_t thresh) { }'),
    ])
    edit('arch/wasm/kernel/traps.c', [
        ('''static DEFINE_PER_CPU(u32, tp_last_page_heat_pcpu);
#define tp_last_page_heat (*this_cpu_ptr(&tp_last_page_heat_pcpu))
#else
static u32 tp_last_jit_threshold;
static u32 tp_last_page_heat;''',
         '''static DEFINE_PER_CPU(u32, tp_last_page_heat_pcpu);
#define tp_last_page_heat (*this_cpu_ptr(&tp_last_page_heat_pcpu))
static DEFINE_PER_CPU(u32, tp_last_shared_fast_pcpu);
#define tp_last_shared_fast (*this_cpu_ptr(&tp_last_shared_fast_pcpu))
#else
static u32 tp_last_jit_threshold;
static u32 tp_last_page_heat;
static u32 tp_last_shared_fast;'''),
        ('''\tu32 req_ph = (cid >= 2 && cid <= 11) ? READ_ONCE(tp_page_heat_thresh) : 0U;
\tif (unlikely(req_ph != tp_last_page_heat)) {
\t\ttp_last_page_heat = req_ph;
\t\tkw_set_page_heat(wasm_kw_cpu, req_ph);
\t}''',
         '''\tu32 raw_ph = READ_ONCE(tp_page_heat_thresh);
\tu32 req_ph = (cid >= 2 && cid <= 11 && raw_ph >= 4096U) ? raw_ph : 0U;
\tif (unlikely(req_ph != tp_last_page_heat)) {
\t\ttp_last_page_heat = req_ph;
\t\tkw_set_page_heat(wasm_kw_cpu, req_ph);
\t}
\tu32 req_sf = (cid >= 2 && cid <= 11 && raw_ph != 1U && READ_ONCE(tp_yield_cpu0_us) <= 4000U) ? 32768U : 0U;
\tif (unlikely(req_sf != tp_last_shared_fast)) {
\t\ttp_last_shared_fast = req_sf;
\t\tkw_set_shared_fast(wasm_kw_cpu, req_sf);
\t}'''),
    ])


if OPT_PREEMPT_FIX:
    edit('kernel/sched/fair.c', [
        ('''extern u32 tp_yield_us;

static void wakeup_preempt_fair(struct rq *rq, struct task_struct *p, int wake_flags)''',
         '''extern u32 tp_yield_us;
extern u32 tp_yield_bg_us;

static void wakeup_preempt_fair(struct rq *rq, struct task_struct *p, int wake_flags)'''),
        ('''\tif (unlikely(READ_ONCE(tp_yield_us) < 10000U &&
\t\t     task_nice(p) < 0 && task_nice(donor) >= 0))
\t\tgoto preempt;''',
         '''\tif (unlikely((READ_ONCE(tp_yield_us) < 10000U ||
\t\t      READ_ONCE(tp_yield_bg_us) < 10000U) &&
\t\t     task_nice(p) < 0 && task_nice(donor) >= 0))
\t\tgoto preempt;'''),
    ])

if OPT_SCHED_STICKY:
    fair = ksrc / 'kernel/sched/fair.c'
    s = fair.read_text()
    ns, count = re.subn(
        r'(sysctl_sched_migration_cost\s*=\s*)500000(U?L?)\s*;',
        r'\g<1>3000000\g<2>;',
        s,
    )
    if count != 1:
        hits = [ln.strip() for ln in s.splitlines() if 'migration_cost' in ln][:8]
        raise ValueError(f'Expected 1 sysctl_sched_migration_cost=500000 match, got {count}; lines={hits}')
    fair.write_text(ns)

print(f'Applied kw-v21-linux (preempt_fix={OPT_PREEMPT_FIX}, sched_sticky={OPT_SCHED_STICKY}) to {ksrc}')
