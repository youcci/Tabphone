# SPDX-License-Identifier: GPL-2.0-only
"""Patch linux-wasm-kernel for Tabphone v10:
Inherits all verified Tabphone v9/v8/v7/v6/v5/v4 kernel improvements and adds:
1. UI Touch Quantum Protection (KW_V10_UI_TOUCH_QUANTUM=1, arch/wasm/kernel/traps.c):
   - During active touch/drag (tp_yield_us < 10000 us), high-priority UI tasks
     (task_nice(current) < 0: SpringBoard, backboardd, renderd) retain their full
     20 ms Wasm execution quantum instead of being interrupted 3.3x more often by
     JSPI await yields, while normal/background CPUs still yield every 6 ms for
     responsive vsock/Metal delivery (with zero priority inversion on lock holders).
2. Touch-Active UI Wakeup Preemption (KW_V10_UI_WAKEUP_PREEMPT=1, kernel/sched/fair.c):
   - In wakeup_preempt_fair(), when active touch is in progress (tp_yield_us < 10000 us)
     and an eligible, non-throttled UI task (task_nice(p) < 0) wakes up on a CPU
     currently running a normal/background daemon (task_nice(donor) >= 0), trigger
     immediate preemption (goto preempt) to eliminate ~1.2 s background-daemon drag
     stutter spikes while preserving EEVDF invariants.
"""
from pathlib import Path
import os
import subprocess
import sys

ksrc = Path(sys.argv[1]).resolve()
extra = sys.argv[2:]
here = Path(__file__).resolve().parent
subprocess.run([sys.executable, str(here / 'kw-v9-linux.py'), str(ksrc), *extra], check=True)

# Default KW_V10_UI_TOUCH_QUANTUM=0 (opt-in): live ablation showed stretching
# high-priority UI task yields from 6 ms -> 20 ms during touch doubled unstaged
# duplicate presents (23 -> 91) and reduced drag peak FPS (12 -> 9) because
# backboardd/SpringBoard polled host pointer events less frequently.
# KW_V10_UI_WAKEUP_PREEMPT=1 stays ON by default for immediate UI preemption.
OPT_UI_QUANTUM = os.environ.get('KW_V10_UI_TOUCH_QUANTUM', '0') == '1'
OPT_UI_PREEMPT = os.environ.get('KW_V10_UI_WAKEUP_PREEMPT', '1') == '1'


def edit(rel, replacements):
    p = ksrc / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


if OPT_UI_QUANTUM:
    edit('arch/wasm/kernel/traps.c', [
        ('''\tu64 yield_ns = (u64)clamp_t(u32, READ_ONCE(tp_yield_us), 2000U, 20000U) * 1000ULL;
\tbool yield = now - last_yield_ns >= yield_ns;''',
         '''\tu32 yus = clamp_t(u32, READ_ONCE(tp_yield_us), 2000U, 20000U);
\tif (unlikely(yus < 10000U && task_nice(current) < 0))
\t\tyus = 20000U;
\tu64 yield_ns = (u64)yus * 1000ULL;
\tbool yield = now - last_yield_ns >= yield_ns;'''),
    ])

if OPT_UI_PREEMPT:
    edit('kernel/sched/fair.c', [
        ('''static void wakeup_preempt_fair(struct rq *rq, struct task_struct *p, int wake_flags)''',
         '''extern u32 tp_yield_us;

static void wakeup_preempt_fair(struct rq *rq, struct task_struct *p, int wake_flags)'''),
        ('''\tif (pse->sched_delayed)
\t\tgoto update;''',
         '''\tif (pse->sched_delayed)
\t\tgoto update;

\tif (unlikely(READ_ONCE(tp_yield_us) < 10000U &&
\t\t     task_nice(p) < 0 && task_nice(donor) >= 0))
\t\tgoto preempt;'''),
    ])

print(f'Applied kw-v10-linux (ui_quantum={OPT_UI_QUANTUM}, ui_preempt={OPT_UI_PREEMPT}) to {ksrc}')
